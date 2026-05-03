export function shortFigure(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${Math.round(abs / 1e8) / 10}B`;
  if (abs >= 1e6) return `${sign}${Math.round(abs / 1e5) / 10}M`;
  if (abs >= 1e3) return `${sign}${Math.round(abs / 1e2) / 10}K`;
  if (abs === 0) return '0';
  return `${sign}${Math.round(abs * 100) / 100}`;
}

function injectAxisFormatter(axis: any): void {
  if (!axis) return;
  const axes = Array.isArray(axis) ? axis : [axis];
  for (const ax of axes) {
    if (ax.type === 'value' || ax.type === 'log') {
      ax.axisLabel = ax.axisLabel ?? {};
      ax.axisLabel.formatter = (v: number) => shortFigure(v);
    }
  }
}

export function injectFormatters(option: any): any {
  if (!option || typeof option !== 'object') return option;
  injectAxisFormatter(option.xAxis);
  injectAxisFormatter(option.yAxis);
  if (option.tooltip) {
    option.tooltip.valueFormatter = (v: number) =>
      typeof v === 'number' ? shortFigure(v) : v;
  }
  if (Array.isArray(option.series)) {
    for (const s of option.series) {
      if (!s) continue;
      if (s.label?.show) {
        s.label.formatter = (params: any) => {
          const val = params?.value ?? params?.data?.value ?? params?.data;
          return typeof val === 'number' ? shortFigure(val) : val;
        };
      }
      if (s.type === 'gauge' && s.detail) {
        s.detail.formatter = (v: number) => shortFigure(v);
      }
    }
  }
  return option;
}
