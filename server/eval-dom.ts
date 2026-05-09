import { OKABE_ITO } from './design-tokens.js';

interface DomCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export function runDomEval(
  html: string,
  vizType?: string,
): { mechanicalScore: number; checks: DomCheck[]; fixes: string[] } {
  const checks: DomCheck[] = [];
  const fixes: string[] = [];

  // 1. echarts-exists: div id="chart" AND echarts script tag present
  {
    const hasChartDiv = /id=["']chart["']/.test(html);
    const hasEchartsScript = /echarts/.test(html);
    const pass = hasChartDiv && hasEchartsScript;
    const missingParts: string[] = [];
    if (!hasChartDiv) missingParts.push('#chart div');
    if (!hasEchartsScript) missingParts.push('echarts script');
    checks.push({
      name: 'echarts-exists',
      pass,
      detail: pass
        ? 'ECharts container and script found'
        : `Missing: ${missingParts.join(', ')}`,
    });
  }

  // 2. title-present: non-empty <title>
  {
    const match = html.match(/<title>([^<]*)<\/title>/i);
    const pass = match != null && match[1].trim().length > 0;
    checks.push({
      name: 'title-present',
      pass,
      detail: pass
        ? `Title: "${match![1].trim()}"`
        : 'No <title> element found or title is empty',
    });
  }

  // 3. title-descriptive: not one of the generic titles
  {
    const match = html.match(/<title>([^<]*)<\/title>/i);
    const titleText = match ? match[1].trim() : '';
    const genericTitles = ['bar chart', 'line chart', 'chart', 'untitled', 'echarts'];
    const pass = titleText.length > 0 && !genericTitles.includes(titleText.toLowerCase());
    checks.push({
      name: 'title-descriptive',
      pass,
      detail: pass
        ? `Descriptive title: "${titleText}"`
        : titleText.length === 0
          ? 'No title to evaluate'
          : `Generic title: "${titleText}"`,
    });
  }

  // 4. axes-labeled: xAxis name or yAxis name, or axisLabel pattern
  {
    const xAxisName = /xAxis\s*:\s*\{[^}]*\bname\s*:/.test(html);
    const yAxisName = /yAxis\s*:\s*\{[^}]*\bname\s*:/.test(html);
    const axisLabel = /axisLabel/.test(html);
    const pass = xAxisName || yAxisName || axisLabel;
    checks.push({
      name: 'axes-labeled',
      pass,
      detail: pass
        ? `Axis labels found (xAxis.name:${xAxisName}, yAxis.name:${yAxisName}, axisLabel:${axisLabel})`
        : 'No axis name or axisLabel configuration found',
    });
  }

  // 5. tooltip-configured: tooltip config present (handles both raw JS and JSON.stringify'd)
  {
    const pass = /["']?tooltip["']?\s*:\s*\{/.test(html) || /"tooltip"\s*:\s*\{/.test(html);
    checks.push({
      name: 'tooltip-configured',
      pass,
      detail: pass
        ? 'Tooltip configuration found'
        : 'No tooltip configuration found',
    });
  }

  // 6. okabe-ito-palette: at least 2 of the 6 hex values present (case-insensitive)
  {
    const htmlLower = html.toLowerCase();
    const found = OKABE_ITO.filter((hex) => htmlLower.includes(hex.toLowerCase()));
    const pass = found.length >= 2;
    checks.push({
      name: 'okabe-ito-palette',
      pass,
      detail: pass
        ? `${found.length} Okabe-Ito colors found: ${found.join(', ')}`
        : `Only ${found.length} Okabe-Ito color(s) found; need at least 2`,
    });
  }

  // 7. font-inter: 'Inter' in the HTML
  {
    const pass = /Inter/.test(html);
    checks.push({
      name: 'font-inter',
      pass,
      detail: pass
        ? 'Inter font reference found'
        : 'Inter font not found in HTML',
    });
  }

  // 8. data-points-sufficient: at least 3 data points in data/links/value arrays
  {
    let maxPoints = 0;
    const patterns = [/data\s*:\s*\[/g, /"data"\s*:\s*\[/g, /"links"\s*:\s*\[/g, /"value"\s*:\s*\[/g];
    for (const re of patterns) {
      let match: RegExpExecArray | null;
      while ((match = re.exec(html)) !== null) {
        let depth = 0;
        let commas = 0;
        for (let j = match.index + match[0].length - 1; j < html.length && j < match.index + 5000; j++) {
          if (html[j] === '[') depth++;
          else if (html[j] === ']') { depth--; if (depth === 0) break; }
          else if (html[j] === ',' && depth === 1) commas++;
        }
        if (commas + 1 > maxPoints) maxPoints = commas + 1;
      }
    }
    const isGauge = vizType === 'gauge' || /type["']?\s*:\s*["']gauge/.test(html);
    const minRequired = isGauge ? 1 : 3;
    const pass = maxPoints >= minRequired;
    checks.push({
      name: 'data-points-sufficient',
      pass,
      detail: pass
        ? `Max data array length: ${maxPoints}${isGauge ? ' (gauge exemption)' : ''}`
        : `Largest data array has ${maxPoints} point(s); need at least ${minRequired}`,
    });
  }

  // 9. no-error-markers: no \bNaN\b, Error:, or console.error
  {
    const hasNaN = /\bNaN\b/.test(html);
    const hasErrorColon = /Error:/.test(html);
    const hasConsoleError = /console\.error/.test(html);
    const pass = !hasNaN && !hasErrorColon && !hasConsoleError;
    const markers: string[] = [];
    if (hasNaN) markers.push('NaN');
    if (hasErrorColon) markers.push('Error:');
    if (hasConsoleError) markers.push('console.error');
    checks.push({
      name: 'no-error-markers',
      pass,
      detail: pass
        ? 'No error markers found'
        : `Error markers present: ${markers.join(', ')}`,
    });
  }

  // 10. design-tokens: all four CSS custom properties present
  {
    const hasBg = /--bg\b/.test(html);
    const hasSurface = /--surface\b/.test(html);
    const hasText = /--text\b/.test(html);
    const hasFont = /--font\b/.test(html);
    const pass = hasBg && hasSurface && hasText && hasFont;
    const missing: string[] = [];
    if (!hasBg) missing.push('--bg');
    if (!hasSurface) missing.push('--surface');
    if (!hasText) missing.push('--text');
    if (!hasFont) missing.push('--font');
    checks.push({
      name: 'design-tokens',
      pass,
      detail: pass
        ? 'All design tokens present (--bg, --surface, --text, --font)'
        : `Missing design tokens: ${missing.join(', ')}`,
    });
  }

  // 11. series-has-values: series[].data contains at least one non-zero numeric value
  {
    const seriesMatch = html.match(/["']?series["']?\s*:\s*\[/);
    let pass = true;
    let detail = 'Series data contains non-zero values';
    if (seriesMatch) {
      const seriesStart = seriesMatch.index! + seriesMatch[0].length;
      const seriesBlock = html.slice(seriesStart, seriesStart + 8000);
      const dataArrays = [...seriesBlock.matchAll(/["']?data["']?\s*:\s*\[([^\]]{0,2000})\]/g)];
      if (dataArrays.length > 0) {
        const hasNonZero = dataArrays.some(m => {
          const nums = m[1].match(/-?\d+\.?\d*/g);
          return nums != null && nums.some(n => parseFloat(n) !== 0);
        });
        if (!hasNonZero) {
          pass = false;
          detail = 'All series data values are zero or empty — chart appears blank';
        }
      }
    }
    checks.push({ name: 'series-has-values', pass, detail });
  }

  // 12. axis-labels-diverse: category axis labels should not all be the same string
  {
    const axisDataMatch = html.match(/["']?data["']?\s*:\s*\[([^\]]{1,2000})\]/);
    let pass = true;
    let detail = 'No category axis data found or labels are diverse';
    if (axisDataMatch) {
      const raw = axisDataMatch[1];
      const labels = raw.match(/["']([^"']+)["']/g)?.map(s => s.replace(/["']/g, '')) ?? [];
      if (labels.length >= 3) {
        const freq = new Map<string, number>();
        for (const l of labels) freq.set(l, (freq.get(l) ?? 0) + 1);
        const maxFreq = Math.max(...freq.values());
        if (maxFreq / labels.length > 0.5) {
          pass = false;
          const repeated = [...freq.entries()].find(([, c]) => c === maxFreq)![0];
          detail = `"${repeated}" appears ${maxFreq}/${labels.length} times (>${Math.round(50)}% identical)`;
        }
      }
    }
    checks.push({ name: 'axis-labels-diverse', pass, detail });
  }

  const passCount = checks.filter((c) => c.pass).length;
  const mechanicalScore = passCount / checks.length;

  checks.forEach((c) => {
    if (!c.pass) {
      fixes.push(generateFix(c.name));
    }
  });

  return { mechanicalScore, checks, fixes };
}

function generateFix(checkName: string): string {
  const fixMap: Record<string, string> = {
    'echarts-exists': 'Initialize ECharts on the #chart container',
    'title-present': 'Set a descriptive page title',
    'title-descriptive': 'Replace generic title with one describing the data (e.g., "Q1 Revenue by Segment")',
    'axes-labeled': 'Add name property to xAxis and yAxis in ECharts config',
    'tooltip-configured': 'Add tooltip: { trigger: "axis" } or tooltip: { trigger: "item" } to config',
    'okabe-ito-palette': 'Use Okabe-Ito colorblind-safe palette: #56b4e9, #e69f00, #009e73, #d55e00, #cc79a7, #f0e442',
    'font-inter': 'Set fontFamily to "Inter" in textStyle',
    'data-points-sufficient': 'Ensure data series has at least 3 data points',
    'no-error-markers': 'Fix errors: remove NaN/undefined values from data, resolve console errors',
    'design-tokens': 'Include CSS custom properties: --bg, --surface, --text, --font from design tokens',
    'axis-labels-diverse': 'Your category axis repeats the same label — use a different column (e.g., period, category, segment) as the x-axis data source instead of metric name',
  };
  return fixMap[checkName] ?? `Fix: ${checkName}`;
}
