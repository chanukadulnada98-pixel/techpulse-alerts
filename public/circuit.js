// Subtle PCB Circuit Pulse Background — Electric Blue in Dark Mode, Crisp Black in Light Mode (every 6s)
(function () {
  const canvas = document.getElementById('circuitCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let width = 0;
  let height = 0;
  let dpr = 1;
  let traces = [];
  let animating = false;
  let waveStartTime = 0;
  let intervalId = null;

  const WAVE_INTERVAL_MS = 6000; // Full-screen pulse every 6 seconds
  const WAVE_DURATION_MS = 1600; // Snappy 1.6s wave across all traces

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function buildTraces() {
    traces = [];
    const cols = Math.max(5, Math.floor(width / 85));
    const rows = Math.max(7, Math.floor(height / 110));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (Math.random() > 0.62) continue;

        const baseX = (c + 0.15 + Math.random() * 0.7) * (width / cols);
        const baseY = (r + 0.15 + Math.random() * 0.7) * (height / rows);
        const vertical = Math.random() > 0.35;
        const dir = Math.random() > 0.5 ? 1 : -1;
        const bundleCount = Math.random() > 0.65 ? (Math.random() > 0.5 ? 3 : 2) : 1;
        const spacing = 7;

        const seg1 = 38 + Math.random() * 68;
        const diag = 14 + Math.random() * 26;
        const seg2 = 26 + Math.random() * 64;
        const bendDir = Math.random() > 0.5 ? 1 : -1;

        for (let b = 0; b < bundleCount; b++) {
          const offset = b * spacing;
          const pts = [];
          const sx = vertical ? baseX + offset : baseX;
          const sy = vertical ? baseY : baseY + offset;
          pts.push({ x: sx, y: sy });

          if (vertical) {
            const y1 = sy + dir * (seg1 + b * 6);
            pts.push({ x: sx, y: y1 });
            const x2 = sx + bendDir * diag;
            const y2 = y1 + dir * diag;
            pts.push({ x: x2, y: y2 });
            pts.push({ x: x2, y: y2 + dir * (seg2 - b * 5) });
          } else {
            const x1 = sx + dir * (seg1 + b * 6);
            pts.push({ x: x1, y: sy });
            const x2 = x1 + dir * diag;
            const y2 = sy + bendDir * diag;
            pts.push({ x: x2, y: y2 });
            pts.push({ x: x2 + dir * (seg2 - b * 5), y: y2 });
          }

          let totalLen = 0;
          const cumLen = [0];
          for (let i = 1; i < pts.length; i++) {
            totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
            cumLen.push(totalLen);
          }

          traces.push({
            pts,
            cumLen,
            totalLen,
            delay: Math.random() * 450,
            duration: 650 + Math.random() * 450,
          });
        }
      }
    }
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildTraces();
    drawStaticBase();
  }

  function pointAt(trace, dist) {
    const d = Math.max(0, Math.min(trace.totalLen, dist));
    for (let i = 1; i < trace.cumLen.length; i++) {
      if (d <= trace.cumLen[i]) {
        const segLen = trace.cumLen[i] - trace.cumLen[i - 1] || 1;
        const t = (d - trace.cumLen[i - 1]) / segLen;
        const p0 = trace.pts[i - 1];
        const p1 = trace.pts[i];
        return { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
      }
    }
    return trace.pts[trace.pts.length - 1];
  }

  function strokeSubPath(trace, startDist, endDist) {
    const a = Math.max(0, startDist);
    const b = Math.min(trace.totalLen, endDist);
    if (b <= a) return;

    const pStart = pointAt(trace, a);
    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);

    for (let i = 1; i < trace.pts.length; i++) {
      const len = trace.cumLen[i];
      if (len > a && len < b) {
        ctx.lineTo(trace.pts[i].x, trace.pts[i].y);
      }
    }
    const pEnd = pointAt(trace, b);
    ctx.lineTo(pEnd.x, pEnd.y);
    ctx.stroke();
  }

  function drawStaticBase() {
    ctx.clearRect(0, 0, width, height);
    const dark = isDark();

    ctx.save();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = dark ? 'rgba(56, 189, 248, 0.06)' : 'rgba(13, 13, 13, 0.07)';
    for (const tr of traces) {
      ctx.beginPath();
      ctx.moveTo(tr.pts[0].x, tr.pts[0].y);
      for (let i = 1; i < tr.pts.length; i++) ctx.lineTo(tr.pts[i].x, tr.pts[i].y);
      ctx.stroke();

      const end = tr.pts[tr.pts.length - 1];
      ctx.beginPath();
      ctx.arc(end.x, end.y, 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function renderFrame(now) {
    const dark = isDark();
    const elapsed = now - waveStartTime;
    drawStaticBase();

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const tr of traces) {
      const local = elapsed - tr.delay;
      if (local < 0 || local > tr.duration) continue;

      const progress = local / tr.duration;
      const tailLen = Math.min(72, tr.totalLen * 0.55);
      const headDist = progress * (tr.totalLen + tailLen);
      const tailDist = headDist - tailLen;
      const fade = Math.sin(progress * Math.PI);

      if (dark) {
        const alpha = 0.82 * fade;
        ctx.shadowColor = 'rgba(56, 189, 248, 0.95)';
        ctx.shadowBlur = 12;
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = `rgba(37, 130, 246, ${alpha})`;
        strokeSubPath(tr, tailDist, headDist);

        ctx.shadowBlur = 5;
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = `rgba(224, 242, 254, ${Math.min(1, alpha * 1.25)})`;
        strokeSubPath(tr, Math.max(tailDist, headDist - 26), headDist);

        if (headDist >= tr.totalLen - 8) {
          const end = tr.pts[tr.pts.length - 1];
          const ringAlpha = Math.max(0, 1 - (headDist - tr.totalLen) / tailLen) * 0.7;
          ctx.shadowBlur = 8;
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = `rgba(125, 211, 252, ${ringAlpha})`;
          ctx.beginPath();
          ctx.arc(end.x, end.y, 3, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        // Light mode: crisp ink-black electronic pulse
        const alpha = 0.75 * fade;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
        ctx.shadowBlur = 6;
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = `rgba(13, 13, 13, ${alpha})`;
        strokeSubPath(tr, tailDist, headDist);

        ctx.shadowBlur = 0;
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = `rgba(0, 0, 0, ${Math.min(1, alpha * 1.2)})`;
        strokeSubPath(tr, Math.max(tailDist, headDist - 26), headDist);

        if (headDist >= tr.totalLen - 8) {
          const end = tr.pts[tr.pts.length - 1];
          const ringAlpha = Math.max(0, 1 - (headDist - tr.totalLen) / tailLen) * 0.75;
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = `rgba(13, 13, 13, ${ringAlpha})`;
          ctx.beginPath();
          ctx.arc(end.x, end.y, 3, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    if (elapsed < WAVE_DURATION_MS) {
      requestAnimationFrame(renderFrame);
    } else {
      animating = false;
      drawStaticBase();
    }
  }

  function triggerPulse() {
    if (document.hidden) return;
    waveStartTime = performance.now();
    if (!animating) {
      animating = true;
      requestAnimationFrame(renderFrame);
    }
  }

  function startSchedule() {
    if (intervalId) clearInterval(intervalId);
    intervalId = setInterval(() => {
      if (!document.hidden) triggerPulse();
    }, WAVE_INTERVAL_MS);
  }

  window.addEventListener('resize', resize);
  window.triggerCircuitPulse = function () {
    drawStaticBase();
    triggerPulse();
    startSchedule();
  };

  resize();
  setTimeout(triggerPulse, 300);
  startSchedule();
})();
