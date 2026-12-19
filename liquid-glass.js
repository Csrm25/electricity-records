(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var filterSeq = 0;

  // Feature-detect real Chromium backdrop-filter: url(#...) support
  function supportsSvgBackdropFilter() {
    try {
      var ua = navigator.userAgent || '';
      var isChromium = /Chrome|Chromium|Edg\//.test(ua) && !/Safari\/(?!.*Chrome)/.test(ua);
      if (!isChromium) return false;
      if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
      return CSS.supports('backdrop-filter', 'url(#lg-test)');
    } catch (e) {
      return false;
    }
  }

  // Generate rounded-rect SDF displacement map on an offscreen canvas.
  // Neutral (128,128) in the center keeps text sharp; outward normals peak along the rim bezel.
  function createSdfDisplacementDataUrl(width, height, radius, bezel) {
    var w = Math.max(24, Math.min(512, Math.round(width)));
    var h = Math.max(24, Math.min(512, Math.round(height)));
    var r = Math.max(4, Math.min(radius, Math.min(w, h) / 2 - 1));
    var b = Math.max(6, Math.min(bezel, Math.min(w, h) / 3));

    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;

    var img = ctx.createImageData(w, h);
    var data = img.data;
    var hw = w * 0.5;
    var hh = h * 0.5;
    var ix = Math.max(1, hw - r);
    var iy = Math.max(1, hh - r);

    for (var y = 0; y < h; y++) {
      var py = (y + 0.5) - hh;
      var ay = Math.abs(py);
      var qy = ay - iy;
      for (var x = 0; x < w; x++) {
        var px = (x + 0.5) - hw;
        var ax = Math.abs(px);
        var qx = ax - ix;

        var ox = qx > 0 ? qx : 0;
        var oy = qy > 0 ? qy : 0;
        var outside = Math.sqrt(ox * ox + oy * oy);
        var inside = Math.min(Math.max(qx, qy), 0);
        var dist = outside + inside - r; // negative inside rounded rect

        var nx = 0;
        var ny = 0;
        if (dist <= 0 && dist > -b) {
          var t = 1 - Math.abs(dist) / b; // 0 inside flat core, 1 at rim edge
          var strength = t * t * (3 - 2 * t); // smoothstep bezel curve
          var gx = 0;
          var gy = 0;
          if (qx > 0 || qy > 0) {
            var len = Math.sqrt(ox * ox + oy * oy) || 1;
            gx = (ox / len) * (px < 0 ? -1 : 1);
            gy = (oy / len) * (py < 0 ? -1 : 1);
          } else if (qx > qy) {
            gx = px < 0 ? -1 : 1;
          } else {
            gy = py < 0 ? -1 : 1;
          }
          nx = gx * strength;
          ny = gy * strength;
        }

        var idx = (y * w + x) * 4;
        data[idx] = Math.max(0, Math.min(255, Math.round(128 + nx * 127)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + ny * 127)));
        data[idx + 2] = 128;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function ensureSvgDefs() {
    var existing = document.getElementById('liquid-glass-svg-defs');
    if (existing) return existing;
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'fixed';
    svg.style.width = '0';
    svg.style.height = '0';
    svg.style.pointerEvents = 'none';
    svg.style.overflow = 'hidden';
    var defs = document.createElementNS(NS, 'defs');
    defs.id = 'liquid-glass-svg-defs';
    svg.appendChild(defs);
    document.body.appendChild(svg);
    return defs;
  }

  function createRefractionFilter(id, dataUrl, scale) {
    var defs = ensureSvgDefs();
    var old = document.getElementById(id);
    if (old && old.parentNode) old.parentNode.removeChild(old);

    var filter = document.createElementNS(NS, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('x', '0%');
    filter.setAttribute('y', '0%');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    var feImg = document.createElementNS(NS, 'feImage');
    feImg.setAttribute('href', dataUrl);
    feImg.setAttribute('result', 'sdfMap');
    feImg.setAttribute('preserveAspectRatio', 'none');
    filter.appendChild(feImg);

    // Subtle RGB chromatic aberration rim fringing
    var dispR = document.createElementNS(NS, 'feDisplacementMap');
    dispR.setAttribute('in', 'SourceGraphic');
    dispR.setAttribute('in2', 'sdfMap');
    dispR.setAttribute('scale', String(scale + 2));
    dispR.setAttribute('xChannelSelector', 'R');
    dispR.setAttribute('yChannelSelector', 'G');
    dispR.setAttribute('result', 'rShift');
    filter.appendChild(dispR);

    var matR = document.createElementNS(NS, 'feColorMatrix');
    matR.setAttribute('in', 'rShift');
    matR.setAttribute('type', 'matrix');
    matR.setAttribute('values', '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0');
    matR.setAttribute('result', 'rOnly');
    filter.appendChild(matR);

    var dispG = document.createElementNS(NS, 'feDisplacementMap');
    dispG.setAttribute('in', 'SourceGraphic');
    dispG.setAttribute('in2', 'sdfMap');
    dispG.setAttribute('scale', String(scale));
    dispG.setAttribute('xChannelSelector', 'R');
    dispG.setAttribute('yChannelSelector', 'G');
    dispG.setAttribute('result', 'gShift');
    filter.appendChild(dispG);

    var matG = document.createElementNS(NS, 'feColorMatrix');
    matG.setAttribute('in', 'gShift');
    matG.setAttribute('type', 'matrix');
    matG.setAttribute('values', '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0');
    matG.setAttribute('result', 'gOnly');
    filter.appendChild(matG);

    var dispB = document.createElementNS(NS, 'feDisplacementMap');
    dispB.setAttribute('in', 'SourceGraphic');
    dispB.setAttribute('in2', 'sdfMap');
    dispB.setAttribute('scale', String(Math.max(1, scale - 2)));
    dispB.setAttribute('xChannelSelector', 'R');
    dispB.setAttribute('yChannelSelector', 'G');
    dispB.setAttribute('result', 'bShift');
    filter.appendChild(dispB);

    var matB = document.createElementNS(NS, 'feColorMatrix');
    matB.setAttribute('in', 'bShift');
    matB.setAttribute('type', 'matrix');
    matB.setAttribute('values', '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0');
    matB.setAttribute('result', 'bOnly');
    filter.appendChild(matB);

    var blendRG = document.createElementNS(NS, 'feBlend');
    blendRG.setAttribute('in', 'rOnly');
    blendRG.setAttribute('in2', 'gOnly');
    blendRG.setAttribute('mode', 'screen');
    blendRG.setAttribute('result', 'rg');
    filter.appendChild(blendRG);

    var blendRGB = document.createElementNS(NS, 'feBlend');
    blendRGB.setAttribute('in', 'rg');
    blendRGB.setAttribute('in2', 'bOnly');
    blendRGB.setAttribute('mode', 'screen');
    filter.appendChild(blendRGB);

    defs.appendChild(filter);
  }

  function attachPointerSheen(el) {
    el.addEventListener('pointermove', function (e) {
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var x = ((e.clientX - rect.left) / rect.width) * 100;
      var y = ((e.clientY - rect.top) / rect.height) * 100;
      el.style.setProperty('--lg-mx', x.toFixed(1) + '%');
      el.style.setProperty('--lg-my', y.toFixed(1) + '%');
      el.style.setProperty('--lg-sheen-o', '1');
    }, { passive: true });

    el.addEventListener('pointerleave', function () {
      el.style.setProperty('--lg-sheen-o', '0');
    }, { passive: true });
  }

  function init() {
    var nodes = document.querySelectorAll('[data-liquid-glass]');
    if (!nodes.length) return;

    var canRefract = supportsSvgBackdropFilter();
    var ro = null;

    if (canRefract && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function (entries) {
        entries.forEach(function (entry) {
          var el = entry.target;
          var rect = el.getBoundingClientRect();
          if (rect.width < 12 || rect.height < 12) return;
          var fid = el.getAttribute('data-lg-filter-id');
          if (!fid) return;
          var radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 16;
          var dataUrl = createSdfDisplacementDataUrl(rect.width, rect.height, radius, 18);
          if (!dataUrl) return;
          createRefractionFilter(fid, dataUrl, 12);
          el.style.backdropFilter = 'url(#' + fid + ') blur(14px) saturate(180%) brightness(1.06)';
          el.style.webkitBackdropFilter = 'blur(16px) saturate(180%) brightness(1.06)';
        });
      });
    }

    nodes.forEach(function (el) {
      attachPointerSheen(el);
      if (canRefract && ro) {
        filterSeq++;
        var fid = 'lg-filter-' + filterSeq;
        el.setAttribute('data-lg-filter-id', fid);
        el.classList.add('lg-refract');
        ro.observe(el);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
