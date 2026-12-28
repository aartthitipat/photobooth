const RES = {
  hd: { width: 1280, height: 720 },
  fhd: { width: 1920, height: 1080 },
  uhd: { width: 3840, height: 2160 }
};

const MESSAGES = {
  NotAllowedError: 'ไม่ได้รับอนุญาตให้ใช้กล้อง กรุณากดอนุญาตที่แถบที่อยู่ของเบราว์เซอร์',
  NotFoundError: 'ไม่พบกล้อง ตรวจสอบสาย USB และเปิดกล้อง Nikon',
  NotReadableError: 'กล้องถูกใช้งานโดยโปรแกรมอื่นอยู่ ปิดโปรแกรมนั้นแล้วลองใหม่',
  OverconstrainedError: 'กล้องไม่รองรับความละเอียดที่เลือก ระบบจะลองค่าที่ต่ำลง',
  SecurityError: 'ต้องเปิดผ่าน localhost หรือ https เท่านั้น',
  AbortError: 'เปิดกล้องไม่สำเร็จ ลองใหม่อีกครั้ง'
};

export class Camera extends EventTarget {
  constructor(video) {
    super();
    this.video = video;
    this.stream = null;
    this.deviceId = localStorage.getItem('pb.camera') || '';
    this.res = localStorage.getItem('pb.res') || 'fhd';
    this.ready = false;
    this.error = '';
    navigator.mediaDevices?.addEventListener?.('devicechange', () => this.dispatchEvent(new Event('devices')));
  }

  async devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const list = await navigator.mediaDevices.enumerateDevices();
    return list.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `กล้อง ${i + 1}` }));
  }

  setDevice(id) {
    this.deviceId = id || '';
    localStorage.setItem('pb.camera', this.deviceId);
    return this.start();
  }

  setResolution(r) {
    this.res = RES[r] ? r : 'fhd';
    localStorage.setItem('pb.res', this.res);
    return this.start();
  }

  stop() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.ready = false;
  }

  async start() {
    this.stop();
    this.error = '';
    if (!navigator.mediaDevices?.getUserMedia) {
      this.error = MESSAGES.SecurityError;
      this.dispatchEvent(new Event('change'));
      return false;
    }
    const r = RES[this.res] || RES.fhd;
    const attempts = [
      { width: { ideal: r.width }, height: { ideal: r.height } },
      { width: { ideal: 1280 }, height: { ideal: 720 } },
      {}
    ];
    let lastErr = null;
    for (const size of attempts) {
      const video = { ...size, frameRate: { ideal: 30 } };
      if (this.deviceId) video.deviceId = { exact: this.deviceId };
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        break;
      } catch (err) {
        lastErr = err;
        if (err.name === 'OverconstrainedError' && this.deviceId && size === attempts[2]) {
          this.deviceId = '';
          localStorage.removeItem('pb.camera');
        }
        if (['NotAllowedError', 'SecurityError'].includes(err.name)) break;
      }
    }
    if (!this.stream) {
      this.error = MESSAGES[lastErr?.name] || `เปิดกล้องไม่ได้ (${lastErr?.name || 'unknown'})`;
      this.dispatchEvent(new Event('change'));
      return false;
    }
    const track = this.stream.getVideoTracks()[0];
    track.addEventListener('ended', () => {
      this.ready = false;
      this.error = 'สัญญาณกล้องหลุด กำลังเชื่อมต่อใหม่…';
      this.dispatchEvent(new Event('change'));
      setTimeout(() => this.start(), 1500);
    });
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});
    await new Promise(res => {
      if (this.video.videoWidth) return res();
      this.video.addEventListener('loadedmetadata', res, { once: true });
      setTimeout(res, 3000);
    });
    this.ready = this.video.videoWidth > 0;
    this.label = track.label;
    this.dispatchEvent(new Event('change'));
    this.dispatchEvent(new Event('devices'));
    return this.ready;
  }

  info() {
    return { width: this.video.videoWidth, height: this.video.videoHeight, label: this.label || '' };
  }
}
