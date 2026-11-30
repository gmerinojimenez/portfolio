/**
 * Renders the weekly report (S12) for its two readers, in Spanish (they are
 * internal):
 *  - renderTelegramSummary: short HTML message, no literal question text.
 *  - renderReportMarkdown: the full report, joining the literal questions
 *    from the log. Sent as a Telegram attachment (`full`) and printed by
 *    `pnpm ai:report`.
 */
import type { QuestionLogEntry } from '../store';
import type { Count, UnansweredQuestion, WeeklyReport } from './report';

/** Telegram's limit is 4,096 characters; keep a margin. */
export const TELEGRAM_MAX_CHARS = 4_000;
export const SUMMARY_LIST_MAX = 10;
const ANSWER_PREVIEW_CHARS = 300;

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const usd = (micro: number): string => `${(micro / 1_000_000).toFixed(4)} $`;

const counts = (list: Count[]): string =>
  list.length ? list.map((c) => `${c.key} ${c.count}`).join(' · ') : '—';

function capped<T>(
  items: T[],
  max: number,
  line: (item: T) => string,
  total = items.length,
): string[] {
  const lines = items.slice(0, max).map(line);
  if (total > max) lines.push(`… y ${total - max} más`);
  return lines;
}

const label = (u: UnansweredQuestion): string =>
  u.answered ? `${u.topic} · ${u.answered}` : `sin clasificar · ${u.outcome}`;

export function renderTelegramSummary(report: WeeklyReport): string {
  const t = report.totals;
  const lines = [
    `<b>Informe semanal de preguntas · ${escapeHtml(report.week)}</b>`,
    '',
    `Preguntas: ${t.questions} (${t.conversations} conversaciones)`,
    `Idioma: ${escapeHtml(counts(report.byLocale))}`,
    `Modo: ${escapeHtml(counts(report.byMode))}`,
    `Resultado: ${escapeHtml(counts(report.byOutcome))}`,
    ...(report.byGate.length
      ? [`Filtro: ${escapeHtml(counts(report.byGate))}`]
      : []),
    `Clasificadas: ${t.classified}/${t.classifiable}`,
    ...(t.errored
      ? [`⚠️ ${t.errored} peticiones del batch fallaron (ver los logs).`]
      : []),
    `Coste: visitantes ${usd(report.visitorCostMicroUsd)} · análisis ${usd(report.batchCostMicroUsd)}`,
    ...(report.incomplete
      ? ['⚠️ El batch no terminó: el informe está incompleto.']
      : []),
  ];
  if (report.topics.length) {
    lines.push('', '<b>Temas</b>');
    lines.push(...report.topics.map((c) => `• ${c.key}: ${c.count}`));
  }
  if (report.missingContent.length) {
    lines.push('', '<b>Contenido que falta</b>');
    lines.push(
      ...capped(
        report.missingContent,
        SUMMARY_LIST_MAX,
        (c) => `• ${escapeHtml(c.key)}${c.count > 1 ? ` (×${c.count})` : ''}`,
      ),
    );
  }
  if (report.unanswered.length) {
    lines.push('', `<b>Sin respuesta (${t.unanswered})</b>`);
    lines.push(
      ...capped(
        report.unanswered,
        SUMMARY_LIST_MAX,
        (u) =>
          `• [${escapeHtml(label(u))}] ${escapeHtml(u.summary ?? '(sin resumen)')}`,
        t.unanswered,
      ),
    );
  }
  if (report.companies.length) {
    lines.push(
      '',
      `Ofertas por empresa: ${escapeHtml(counts(report.companies))}`,
    );
  }

  // Hard guard: drop whole lines from the end so no HTML tag is cut.
  let text = lines.join('\n');
  while (text.length > TELEGRAM_MAX_CHARS && lines.length > 1) {
    lines.pop();
    text = `${lines.join('\n')}\n… (recortado)`;
  }
  return text;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

function shorten(text: string, max: number): string {
  const line = oneLine(text);
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function table(title: string, list: Count[]): string[] {
  if (!list.length) return [];
  return [
    `## ${title}`,
    '',
    '| | Número |',
    '|---|---:|',
    ...list.map((c) => `| ${c.key.replace(/\|/g, '\\|')} | ${c.count} |`),
    '',
  ];
}

/** The full report with the literal questions, joined by `requestId`. */
export function renderReportMarkdown(
  report: WeeklyReport,
  entriesById: ReadonlyMap<string, QuestionLogEntry>,
): string {
  const t = report.totals;
  const out = [
    `# Informe semanal de preguntas · ${report.week}`,
    '',
    `Generado el ${report.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`,
    ...(report.incomplete
      ? ['', '> El batch no terminó a tiempo: faltan clasificaciones.']
      : []),
    '',
    '## Resumen',
    '',
    `- Preguntas: ${t.questions} (${t.conversations} conversaciones)`,
    `- Clasificadas: ${t.classified} de ${t.classifiable} (${t.unclassified} sin clasificar)`,
    ...(t.errored ? [`- Peticiones del batch con error: ${t.errored}`] : []),
    `- Idioma: ${counts(report.byLocale)}`,
    `- Modo: ${counts(report.byMode)}`,
    `- Resultado: ${counts(report.byOutcome)}`,
    ...(report.byGate.length ? [`- Filtro: ${counts(report.byGate)}`] : []),
    `- Coste de las preguntas: ${usd(report.visitorCostMicroUsd)}`,
    `- Coste del análisis: ${usd(report.batchCostMicroUsd)}`,
    '',
    ...table('Temas', report.topics),
    ...table('Contenido que falta', report.missingContent),
    ...table('Fuentes más citadas', report.topSources),
    ...table('Análisis de ofertas por empresa', report.companies),
  ];

  out.push(`## Preguntas sin respuesta (${t.unanswered})`, '');
  if (!report.unanswered.length) out.push('Ninguna.', '');
  if (t.unanswered > report.unanswered.length) {
    out.push(`Se muestran las ${report.unanswered.length} más recientes.`, '');
  }
  for (const u of report.unanswered) {
    const entry = entriesById.get(u.requestId);
    out.push(
      `### ${u.at.slice(0, 16).replace('T', ' ')} UTC · ${label(u)}`,
      '',
    );
    if (entry) {
      out.push(
        `- Pregunta (${entry.locale}, turno ${entry.turn}): ${oneLine(entry.question)}`,
        `- Respuesta: ${shorten(entry.answer, ANSWER_PREVIEW_CHARS)}`,
      );
      if (entry.sources.length)
        out.push(`- Fuentes: ${entry.sources.join(', ')}`);
    } else {
      out.push('- Pregunta: (ya no está en el log)');
    }
    if (u.summary) out.push(`- Resumen: ${u.summary}`);
    if (u.missingContent) out.push(`- Falta: ${u.missingContent}`);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}
