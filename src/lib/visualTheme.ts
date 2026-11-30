export const visualTheme = {
  olive: '#6C703D',
  gold: '#E1B765',
  coral: '#FA9271',
  burgundy: '#601308',
  warmGray: '#F1EFEC',
} as const;

export const graphEdgeColors = {
  normal: visualTheme.olive,
  active: visualTheme.burgundy,
  highlighted: visualTheme.burgundy,
} as const;
