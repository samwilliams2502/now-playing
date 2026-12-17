/* 8 kHz, 16-bit mono WAV: AudioTag's native format. ES5. */
(function () {
  var NP = (window.NP = window.NP || {});
  NP.encodeWav8k = function (samples, rate) {
    var outRate = 8000, ratio = rate / outRate;
    var n = Math.floor(samples.length / ratio);
    var buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, n * 2, true);
    // Average each input window (a crude low-pass) and normalise to use the full range.
    var peak = 1e-6, tmp = new Float32Array(n), i, j;
    for (i = 0; i < n; i++) {
      var a = Math.floor(i * ratio), b = Math.min(samples.length, Math.floor((i + 1) * ratio)), s = 0;
      for (j = a; j < b; j++) s += samples[j];
      tmp[i] = s / Math.max(1, b - a);
      if (Math.abs(tmp[i]) > peak) peak = Math.abs(tmp[i]);
    }
    var g = Math.min(20, 0.9 / peak);
    for (i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, tmp[i] * g)) * 32767, true);
    return buf;
  };
})();
