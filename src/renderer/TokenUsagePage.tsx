import { useMemo, useState } from 'react';
import { Activity, ChartNoAxesCombined, ChartPie, Coins } from 'lucide-react';
import type { ProviderProfile, TokenUsageStats } from '../shared/types';
import type { Texts } from './i18n';

const COLORS = ['#66c9a1', '#6ea8fe', '#f0a65a', '#b18af2', '#ef7a8c', '#52c2d0', '#d7bd65', '#8798a8'];
const number = (value: number) => new Intl.NumberFormat().format(value);
const compact = (value: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export default function TokenUsagePage({ stats, profiles, t }: { stats: TokenUsageStats | null; profiles: ProviderProfile[]; t: Texts }) {
  const [period, setPeriod] = useState<'day' | 'month'>('day');
  const byDate = useMemo(() => {
    if (!stats) return [];
    if (period === 'day') {
      const daily = new Map(stats.days.map(item => [item.date, item]));
      const today = new Date();
      return Array.from({ length: 30 }, (_, index) => {
        const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (29 - index));
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        const item = daily.get(key);
        return { date: key.slice(5), inputTokens: item?.inputTokens ?? 0, outputTokens: item?.outputTokens ?? 0 };
      });
    }
    const months = new Map<string, { date: string; inputTokens: number; outputTokens: number }>();
    for (const day of stats.days) {
      const key = day.date.slice(0, 7); const value = months.get(key) ?? { date: key, inputTokens: 0, outputTokens: 0 };
      value.inputTokens += day.inputTokens; value.outputTokens += day.outputTokens; months.set(key, value);
    }
    const today = new Date();
    return Array.from({ length: 12 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - (11 - index), 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      return months.get(key) ?? { date: key, inputTokens: 0, outputTokens: 0 };
    });
  }, [stats, period]);
  const models = stats?.models.filter(item => item.totalTokens > 0).sort((a, b) => b.totalTokens - a.totalTokens) ?? [];
  const totalInput = models.reduce((sum, item) => sum + item.inputTokens, 0);
  const totalOutput = models.reduce((sum, item) => sum + item.outputTokens, 0);
  const totalTokens = totalInput + totalOutput;
  const labels = new Map(profiles.map(profile => [profile.id, profile.name]));
  const pie = models.map(model => ({ ...model, color: COLORS[models.indexOf(model) % COLORS.length] }));
  let angle = -Math.PI / 2;
  const slices = pie.map(model => {
    const sweep = totalTokens ? (model.totalTokens / totalTokens) * Math.PI * 2 : 0;
    const start = angle; angle += sweep;
    if (sweep >= Math.PI * 2 - 0.00001) return <circle key={model.providerId + model.model} cx="100" cy="100" r="94" fill={model.color}/>;
    const x1 = 100 + 94 * Math.cos(start); const y1 = 100 + 94 * Math.sin(start);
    const x2 = 100 + 94 * Math.cos(angle); const y2 = 100 + 94 * Math.sin(angle);
    return <path key={model.providerId + model.model} d={`M 100 100 L ${x1} ${y1} A 94 94 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`} fill={model.color}/>;
  });
  const width = Math.max(640, byDate.length * (period === 'day' ? 42 : 80));
  const maxValue = Math.max(1, ...byDate.flatMap(item => [item.inputTokens, item.outputTokens]));
  const chartHeight = 220; const pad = { left: 52, right: 18, top: 15, bottom: 34 }; const plotWidth = width - pad.left - pad.right; const plotHeight = chartHeight - pad.top - pad.bottom;
  const x = (index: number) => pad.left + (byDate.length <= 1 ? plotWidth / 2 : (plotWidth * index) / (byDate.length - 1));
  const y = (value: number) => pad.top + plotHeight - (value / maxValue) * plotHeight;
  const line = (pick: (value: typeof byDate[number]) => number) => byDate.map((item, index) => `${index ? 'L' : 'M'} ${x(index)} ${y(pick(item))}`).join(' ');
  const copyDate = (value: string) => value;
  return <section className="content-page token-usage-page">
    <div className="page-heading"><div><div className="eyebrow">ANALYTICS</div><h1>{t.tokenUsage}</h1><p>{t.tokenTrend}</p></div><Activity size={24}/></div>
    <div className="usage-summary">
      <div className="usage-stat"><span><Coins size={16}/>{t.tokenTotal}</span><strong>{number(totalTokens)}</strong></div>
      <div className="usage-stat"><span>{t.tokenInput}</span><strong>{number(totalInput)}</strong></div>
      <div className="usage-stat"><span>{t.tokenOutput}</span><strong>{number(totalOutput)}</strong></div>
    </div>
    {!models.length ? <div className="empty-card usage-empty">{t.tokenNoData}</div> : <>
      <div className="usage-panel"><div className="usage-panel-heading"><h2><ChartPie size={17}/>{t.tokenByModel}</h2><span>{t.tokenTotal}</span></div><div className="usage-pie-layout">
        <svg className="usage-pie" viewBox="0 0 200 200" role="img" aria-label={t.tokenByModel}>{slices}</svg>
        <div className="usage-model-list">{pie.map(model => <div className="usage-model-row" key={`${model.providerId}:${model.model}`}><span className="usage-dot" style={{ background: model.color }}/><span className="usage-model-name" title={`${labels.get(model.providerId) ?? model.providerId} · ${model.model}`}><strong>{model.model}</strong><small>{labels.get(model.providerId) ?? model.providerId}</small></span><span className="usage-model-total">{number(model.totalTokens)}<small>{totalTokens ? `${(model.totalTokens / totalTokens * 100).toFixed(1)}%` : '0%'}</small></span></div>)}</div>
      </div></div>
      <div className="usage-panel"><div className="usage-panel-heading"><h2><ChartNoAxesCombined size={17}/>{t.tokenTrend}</h2><div className="usage-period"><button className={period === 'day' ? 'selected' : ''} onClick={() => setPeriod('day')}>{t.tokenDaily}</button><button className={period === 'month' ? 'selected' : ''} onClick={() => setPeriod('month')}>{t.tokenMonthly}</button></div></div>
        {byDate.length ? <div className="usage-chart-scroll"><svg className="usage-chart" width={width} height={chartHeight} viewBox={`0 0 ${width} ${chartHeight}`} role="img" aria-label={t.tokenTrend}>
          {[0, 1, 2, 3].map((step) => { const value = maxValue * step / 3; const yy = y(value); return <g key={step}><line x1={pad.left} x2={width - pad.right} y1={yy} y2={yy} className="usage-gridline"/><text x={pad.left - 8} y={yy + 4} textAnchor="end" className="usage-axis-label">{compact(value)}</text></g>; })}
          <path d={line(item => item.inputTokens)} className="usage-line usage-input-line"/><path d={line(item => item.outputTokens)} className="usage-line usage-output-line"/>
          {byDate.map((item, index) => <g key={item.date}><circle cx={x(index)} cy={y(item.inputTokens)} r="3" className="usage-point usage-input-point"/><circle cx={x(index)} cy={y(item.outputTokens)} r="3" className="usage-point usage-output-point"/><text x={x(index)} y={chartHeight - 9} textAnchor="middle" className="usage-axis-label">{copyDate(item.date)}</text></g>)}
        </svg></div> : <div className="usage-chart-empty">{t.tokenNoData}</div>}
        <div className="usage-legend"><span><i className="usage-input-point"/>{t.tokenInput}</span><span><i className="usage-output-point"/>{t.tokenOutput}</span></div>
      </div>
    </>}
  </section>;
}
