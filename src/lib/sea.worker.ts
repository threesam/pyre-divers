import {
  type SeaControls,
  type SeaMessage,
  contextOptions,
  startSea,
} from './sea';

let sea: SeaControls;
self.onmessage = ({ data }: MessageEvent<SeaMessage>) => {
  switch (data.type) {
    case 'start': {
      const { canvas, view, still, doDive } = data;
      try {
        const gl = canvas.getContext('webgl2', contextOptions);
        if (!gl || typeof requestAnimationFrame !== 'function') {
          self.postMessage(null);
          return;
        }
        sea = startSea(gl, view, still, doDive);
        self.postMessage(sea.glDive);
      } catch {
        self.postMessage(null);
      }
      break;
    }
    case 'resize':
      sea.resize(data.view);
      break;
    case 'visible':
      sea.visible(data.on);
      break;
    case 'release':
      sea.release();
      break;
    default:
      throw new Error('Unknown sea command');
  }
};
