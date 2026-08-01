// Same spike-detection logic as the self-hosted clip-bot, but tenant-agnostic:
// sensitivity preset is passed in per-instance instead of read from a single
// global config, since tenantManager runs one of these per streamer.

export const SENSITIVITY_PRESETS = {
  low: { velocityMultiplier: 4.0, minMessagesInWindow: 25, cooldownMs: 5 * 60 * 1000 },
  medium: { velocityMultiplier: 2.5, minMessagesInWindow: 15, cooldownMs: 3 * 60 * 1000 },
  high: { velocityMultiplier: 1.6, minMessagesInWindow: 8, cooldownMs: 90 * 1000 },
};

const WINDOW_MS = 30 * 1000;
const EMA_ALPHA = 0.05;

const EVENT_WEIGHTS = { message: 1, cheer: 4, subscribe: 5, raid: 8 };

export class SpikeDetector {
  constructor({ sensitivityKey = 'medium', onSpike }) {
    const preset = SENSITIVITY_PRESETS[sensitivityKey] || SENSITIVITY_PRESETS.medium;
    this.preset = preset;
    this.onSpike = onSpike;
    this.events = [];
    this.baselineVelocity = 0.5;
    this.lastSpikeAt = 0;
  }

  setSensitivity(sensitivityKey) {
    this.preset = SENSITIVITY_PRESETS[sensitivityKey] || this.preset;
  }

  /** For debug logging — a snapshot of where things stand right now. */
  getDebugSnapshot() {
    const totalWeight = this.events.reduce((sum, e) => sum + e.weight, 0);
    return {
      weightInWindow: totalWeight,
      minRequired: this.preset.minMessagesInWindow,
      velocity: this._currentVelocity(),
      baseline: this.baselineVelocity,
    };
  }

  record(eventKind) {
    const weight = EVENT_WEIGHTS[eventKind] ?? 1;
    const now = Date.now();
    this.events.push({ ts: now, weight });
    this._trimWindow(now);
    this._updateBaseline(now);
    this._checkForSpike(now);
  }

  _trimWindow(now) {
    const cutoff = now - WINDOW_MS;
    while (this.events.length && this.events[0].ts < cutoff) this.events.shift();
  }

  _currentVelocity() {
    const totalWeight = this.events.reduce((sum, e) => sum + e.weight, 0);
    return totalWeight / (WINDOW_MS / 1000);
  }

  _updateBaseline(now) {
    const inCooldown = now - this.lastSpikeAt < this.preset.cooldownMs;
    if (!inCooldown) {
      const velocity = this._currentVelocity();
      this.baselineVelocity = EMA_ALPHA * velocity + (1 - EMA_ALPHA) * this.baselineVelocity;
    }
  }

  _checkForSpike(now) {
    if (now - this.lastSpikeAt < this.preset.cooldownMs) return;

    const totalWeight = this.events.reduce((sum, e) => sum + e.weight, 0);
    if (totalWeight < this.preset.minMessagesInWindow) return;

    const velocity = this._currentVelocity();
    const threshold = Math.max(this.baselineVelocity, 0.1) * this.preset.velocityMultiplier;

    if (velocity >= threshold) {
      this.lastSpikeAt = now;
      this.onSpike({ velocity, baseline: this.baselineVelocity, weightInWindow: totalWeight });
    }
  }
}
