export const c = {
  bg: '#0b0d10',
  card: '#14181d',
  raised: '#1b2027',
  border: '#262d37',
  text: '#e6edf3',
  dim: '#8b98a5',
  accent: '#4cc38a',
  accentText: '#06130c',
  blue: '#5aa9f7',
  warn: '#e5a53b',
  danger: '#f2555a',
};
export const stateColor = { running: c.accent, paused: c.warn, stopped: c.dim } as const;
