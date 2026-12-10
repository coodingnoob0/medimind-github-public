import { useMemo, useState } from 'react';
import {
  Chart as ChartJS,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  Legend,
} from 'chart.js';
import { Chart } from 'react-chartjs-2';
import { download } from '../../api/client.js';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ErrorNote, Loading, PageHeader, Section, Segmented } from '../../components/ui.jsx';

ChartJS.register(BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip, Legend);

const RANGES = [
  [7, 'Last 7 days'],
  [30, 'Last 30 days'],
  [90, 'Last 90 days'],
];
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export default function AdherenceReports() {
  const { patientId } = usePatientScope();
  const [days, setDays] = useState(30);
  const params = useMemo(() => {
    const to = new Date();
    const from = new Date(to.getTime() - days * 24 * 3600 * 1000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, [days]);
  const { data, error, loading } = useApi(`/patients/${patientId}/adherence`, params);
  const exporter = useAction();

  const chart = useMemo(() => {
    if (!data) return null;
    const labels = data.days.map((d) => new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
    return {
      data: {
        labels,
        datasets: [
          { type: 'line', label: 'Adherence %', data: data.days.map((d) => d.rate), borderColor: css('--color-brand'), backgroundColor: css('--color-brand'), yAxisID: 'rate', cubicInterpolationMode: 'monotone', spanGaps: true, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2 },
          { type: 'bar', label: 'Taken', data: data.days.map((d) => d.confirmed), backgroundColor: `${css('--color-taken')}73`, hoverBackgroundColor: css('--color-taken'), borderRadius: 3, stack: 'n', yAxisID: 'count' },
          { type: 'bar', label: 'Missed', data: data.days.map((d) => d.missed), backgroundColor: css('--color-missed'), borderRadius: 3, stack: 'n', yAxisID: 'count' },
          { type: 'bar', label: 'Skipped', data: data.days.map((d) => d.skipped), backgroundColor: css('--color-line-strong'), borderRadius: 3, stack: 'n', yAxisID: 'count' },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, pointStyle: 'rectRounded', boxHeight: 8, padding: 16, font: { family: 'Figtree', size: 13 } } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8, color: css('--color-muted') } },
          rate: { position: 'left', min: 0, max: 100, border: { display: false }, grid: { color: css('--color-line') }, ticks: { stepSize: 25, callback: (v) => `${v}%`, color: css('--color-muted') } },
          count: { position: 'right', beginAtZero: true, border: { display: false }, grid: { display: false }, ticks: { precision: 0, color: css('--color-muted') } },
        },
      },
    };
  }, [data]);

  const exportAs = (format) => exporter.run(() => download(`/patients/${patientId}/export`, { ...params, format }));

  return (
    <div className="stagger space-y-6">
      <PageHeader
        title="Adherence"
        action={
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button className="btn-secondary" disabled={exporter.busy} onClick={() => exportAs('pdf')}>
              Export PDF
            </button>
            <button className="btn-secondary" disabled={exporter.busy} onClick={() => exportAs('csv')}>
              Export CSV
            </button>
          </div>
        }
      />
      <Segmented label="Date range" value={days} onChange={setDays} options={RANGES} />
      <ErrorNote>{error || exporter.error}</ErrorNote>
      {loading && !data && <Loading />}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            {[
              ['Adherence', data.totals.rate == null ? '—' : `${data.totals.rate}%`],
              ['On time', data.totals.onTime],
              ['Late', data.totals.late],
              ['Missed', data.totals.missed],
            ].map(([k, v]) => (
              <div key={k} className="card p-4">
                <p className="text-sm text-muted">{k}</p>
                <p className="mt-1 text-2xl font-semibold">{v}</p>
              </div>
            ))}
          </div>
          <Section title="Trend">
            <div className="h-72">{chart && <Chart type="bar" data={chart.data} options={chart.options} />}</div>
            {data.totals.deliveryFailed > 0 && (
              <p className="mt-3 text-sm text-caution">
                {data.totals.deliveryFailed} dose{data.totals.deliveryFailed > 1 ? 's' : ''} had reminders that were never delivered. These are a system
                issue and aren't counted against adherence.
              </p>
            )}
          </Section>
          <Section title="By medication">
            {data.medications.length === 0 ? (
              <p className="text-muted">No doses in this period.</p>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="text-sm text-muted">
                    <th className="py-2 font-medium">Medication</th>
                    <th className="py-2 font-medium">Adherence</th>
                    <th className="hidden py-2 font-medium sm:table-cell">Taken</th>
                    <th className="hidden py-2 font-medium sm:table-cell">Missed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.medications.map((m) => (
                    <tr key={m.id}>
                      <td className="py-3 font-medium">
                        {m.name} <span className="font-normal text-ink-soft">{m.strength}</span>
                      </td>
                      <td className="py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-2.5 w-24 overflow-hidden rounded-full bg-line" aria-hidden>
                            <div className="h-full bg-taken" style={{ width: `${m.rate ?? 0}%` }} />
                          </div>
                          {m.rate == null ? '—' : `${m.rate}%`}
                        </div>
                      </td>
                      <td className="hidden py-3 sm:table-cell">{m.confirmed}</td>
                      <td className="hidden py-3 sm:table-cell">{m.missed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
