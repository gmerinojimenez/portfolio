import { describe, expect, it } from 'vitest';
import {
  CLASSIFICATION_SCHEMA,
  MAX_BATCH_REQUESTS,
  MISSING_CONTENT_MAX_CHARS,
  SUMMARY_MAX_CHARS,
  isClassifiable,
  parseClassification,
  planBatch,
  requestIndex,
} from './classify';
import {
  renderReportMarkdown,
  renderTelegramSummary,
  TELEGRAM_MAX_CHARS,
} from './render';
import { buildReport, MISSING_CONTENT_MAX, UNANSWERED_MAX } from './report';
import { classification, entry } from './test-helpers';
import { isoWeekKey, parseWeekKey, previousWeek } from './week';

describe('ISO weeks', () => {
  it('keys weeks by the year of their Thursday', () => {
    expect(isoWeekKey(new Date('2026-11-30T05:00:00Z'))).toBe('2026-W49');
    expect(isoWeekKey(new Date('2026-11-29T23:59:59Z'))).toBe('2026-W48');
    // 2026-01-01 is a Thursday: week 1 of 2026.
    expect(isoWeekKey(new Date('2026-01-01T00:00:00Z'))).toBe('2026-W01');
    // 2027-01-01 is a Friday: still in 2026-W53.
    expect(isoWeekKey(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeekKey(new Date('2025-12-29T00:00:00Z'))).toBe('2026-W01');
  });

  it('gives the full previous week, Monday first', () => {
    expect(previousWeek(new Date('2026-11-30T06:00:00Z'))).toEqual({
      key: '2026-W48',
      days: [
        '2026-11-23',
        '2026-11-24',
        '2026-11-25',
        '2026-11-26',
        '2026-11-27',
        '2026-11-28',
        '2026-11-29',
      ],
    });
    expect(previousWeek(new Date('2027-01-04T06:00:00Z')).key).toBe('2026-W53');
  });

  it('parses week keys and rejects weeks that do not exist', () => {
    expect(parseWeekKey('2026-W48').days[0]).toBe('2026-11-23');
    expect(parseWeekKey('2026-W53').days[6]).toBe('2027-01-03');
    expect(() => parseWeekKey('2025-W53')).toThrow(/does not exist/);
    expect(() => parseWeekKey('2026-W00')).toThrow(/does not exist/);
    expect(() => parseWeekKey('2026-48')).toThrow(/Invalid week/);
  });
});

describe('classification', () => {
  it('classifies chat questions that reached the model', () => {
    expect(isClassifiable(entry())).toBe(true);
    expect(isClassifiable(entry({ outcome: 'refusal' }))).toBe(true);
    expect(isClassifiable(entry({ outcome: 'max_tokens' }))).toBe(true);
    expect(isClassifiable(entry({ mode: undefined }))).toBe(true);
    expect(isClassifiable(entry({ outcome: 'off_topic' }))).toBe(false);
    expect(isClassifiable(entry({ outcome: 'budget_exhausted' }))).toBe(false);
    expect(isClassifiable(entry({ outcome: 'provider_error' }))).toBe(false);
    expect(isClassifiable(entry({ mode: 'offer' }))).toBe(false);
  });

  it('plans one request per question, capped, keeping the most recent', () => {
    const entries = Array.from({ length: 7 }, (_, i) =>
      entry({ at: `2026-11-2${i}T10:00:00.000Z` }),
    );
    const plan = planBatch([...entries].reverse(), 5);
    expect(plan.skipped).toBe(2);
    expect(plan.requestIds).toEqual(entries.slice(2).map((e) => e.requestId));
    expect(plan.requests.map((r) => r.custom_id)).toEqual([
      'q0',
      'q1',
      'q2',
      'q3',
      'q4',
    ]);
    const [first] = plan.requests;
    expect(first?.params.output_config.format.schema).toBe(
      CLASSIFICATION_SCHEMA,
    );
    expect(first?.params.messages[0]?.content).toContain(entries[2]!.question);
    expect(planBatch(entries).skipped).toBe(0);
    expect(MAX_BATCH_REQUESTS).toBe(500);
  });

  it('maps custom ids back to indexes', () => {
    expect(requestIndex('q12')).toBe(12);
    expect(requestIndex('x12')).toBeNull();
  });

  it('accepts only output that fits the schema', () => {
    const good = classification({ missingContent: '  Experiencia con KMP ' });
    expect(parseClassification(JSON.stringify(good))).toEqual({
      ...good,
      missingContent: 'Experiencia con KMP',
    });
    expect(
      parseClassification(JSON.stringify({ ...good, missingContent: '' }))
        ?.missingContent,
    ).toBeNull();
    expect(parseClassification('not json')).toBeNull();
    expect(
      parseClassification(JSON.stringify({ ...good, topic: 'cooking' })),
    ).toBeNull();
    expect(
      parseClassification(JSON.stringify({ ...good, answered: 'maybe' })),
    ).toBeNull();
    expect(
      parseClassification(JSON.stringify({ ...good, summary: ' ' })),
    ).toBeNull();
    expect(
      parseClassification(JSON.stringify({ ...good, missingContent: 3 })),
    ).toBeNull();
  });

  it('caps the text it keeps from the model', () => {
    const long = parseClassification(
      JSON.stringify(
        classification({
          summary: 'a'.repeat(5000),
          missingContent: 'b'.repeat(5000),
        }),
      ),
    );
    expect(long?.summary).toHaveLength(SUMMARY_MAX_CHARS);
    expect(long?.summary.endsWith('…')).toBe(true);
    expect(long?.missingContent).toHaveLength(MISSING_CONTENT_MAX_CHARS);
  });
});

function sampleReport() {
  const answered = entry({
    locale: 'en',
    sources: ['merlyn', 'tuenti'],
    gate: 'pass',
  });
  const partial = entry({ turn: 2, sources: ['merlyn'] });
  const refused = entry({
    outcome: 'refusal',
    question: 'Secret <b>question</b>',
  });
  const unclassified = entry({ outcome: 'max_tokens' });
  const offTopic = entry({
    outcome: 'off_topic',
    gate: 'reject',
    gateCostMicroUsd: 3,
    costMicroUsd: 0,
  });
  const offer1 = entry({ mode: 'offer', company: 'acme' });
  const offer2 = entry({ mode: 'offer', company: 'acme' });
  const entries = [
    answered,
    partial,
    refused,
    unclassified,
    offTopic,
    offer1,
    offer2,
  ];
  const report = buildReport({
    week: '2026-W48',
    entries,
    classified: [
      { requestId: answered.requestId, ...classification() },
      {
        requestId: partial.requestId,
        ...classification({
          topic: 'technologies',
          answered: 'partial',
          missingContent: 'Experiencia con Kotlin Multiplatform',
          summary: '¿Ha usado KMP?',
        }),
      },
      {
        requestId: refused.requestId,
        ...classification({
          topic: 'technologies',
          answered: 'no',
          missingContent: 'experiencia con kotlin multiplatform.',
          summary: '¿Sabe <script>?',
        }),
      },
    ],
    batchCostMicroUsd: 42,
    incomplete: false,
    now: new Date('2026-11-30T07:00:00Z'),
  });
  return { report, entries, refused, unclassified };
}

describe('buildReport', () => {
  it('computes totals, breakdowns, cost and companies', () => {
    const { report } = sampleReport();
    expect(report.totals).toEqual({
      questions: 7,
      conversations: 6,
      classifiable: 4,
      classified: 3,
      unclassified: 1,
      errored: 0,
      unanswered: 3,
    });
    expect(report.byLocale).toEqual([
      { key: 'es', count: 6 },
      { key: 'en', count: 1 },
    ]);
    expect(report.byMode).toEqual([
      { key: 'chat', count: 5 },
      { key: 'offer', count: 2 },
    ]);
    expect(report.byGate).toEqual([
      { key: 'pass', count: 1 },
      { key: 'reject', count: 1 },
    ]);
    expect(report.visitorCostMicroUsd).toBe(6 * 200 + 3);
    expect(report.batchCostMicroUsd).toBe(42);
    expect(report.topics).toEqual([
      { key: 'technologies', count: 2 },
      { key: 'experience', count: 1 },
    ]);
    expect(report.topSources).toEqual([
      { key: 'merlyn', count: 2 },
      { key: 'tuenti', count: 1 },
    ]);
    expect(report.companies).toEqual([{ key: 'acme', count: 2 }]);
  });

  it('lists unanswered questions by verdict and by outcome, and merges missing content', () => {
    const { report, unclassified } = sampleReport();
    expect(report.unanswered.map((u) => [u.answered, u.outcome])).toEqual([
      ['partial', 'answered'],
      ['no', 'refusal'],
      [null, 'max_tokens'],
    ]);
    expect(report.unanswered[2]?.requestId).toBe(unclassified.requestId);
    expect(report.missingContent).toEqual([
      { key: 'Experiencia con Kotlin Multiplatform', count: 2 },
    ]);
  });
});

describe('rendering', () => {
  it('writes an escaped Telegram summary without literal questions', () => {
    const { report } = sampleReport();
    const html = renderTelegramSummary(report);
    expect(html).toContain('<b>Informe semanal de preguntas · 2026-W48</b>');
    expect(html).toContain('¿Sabe &lt;script&gt;?');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('Secret');
    expect(html).toContain('Experiencia con Kotlin Multiplatform (×2)');
  });

  it('caps lists and stays under Telegram’s limit', () => {
    const entries = Array.from({ length: 400 }, () =>
      entry({ outcome: 'refusal' }),
    );
    const report = buildReport({
      week: '2026-W48',
      entries,
      classified: entries.map((e, i) => ({
        requestId: e.requestId,
        ...classification({
          answered: 'no',
          missingContent: `Contenido que falta número ${i} ${'x'.repeat(200)}`,
          summary: 'y'.repeat(300),
        }),
      })),
      batchCostMicroUsd: 0,
      incomplete: true,
      now: new Date(),
    });
    // The stored report keeps capped lists and capped text, so the weekly
    // record stays far below DynamoDB's 400 KB item limit.
    expect(report.totals.unanswered).toBe(400);
    expect(report.unanswered).toHaveLength(UNANSWERED_MAX);
    expect(report.unanswered.at(-1)?.requestId).toBe(entries.at(-1)?.requestId);
    expect(report.missingContent).toHaveLength(MISSING_CONTENT_MAX);
    expect(JSON.stringify(report).length).toBeLessThan(200_000);
    const html = renderTelegramSummary(report);
    expect(html.length).toBeLessThanOrEqual(TELEGRAM_MAX_CHARS);
    expect(html).toContain('… y 90 más');
    expect(html).toContain('incompleto');
    const md = renderReportMarkdown(report, new Map());
    expect(md).toContain('## Preguntas sin respuesta (400)');
    expect(md).toContain('Se muestran las 200 más recientes.');
  });

  it('joins literal questions into the full Markdown report', () => {
    const { report, entries, refused, unclassified } = sampleReport();
    const byId = new Map(entries.map((e) => [e.requestId, e]));
    byId.delete(unclassified.requestId);
    const md = renderReportMarkdown(report, byId);
    expect(md).toContain('# Informe semanal de preguntas · 2026-W48');
    expect(md).toContain(`Pregunta (es, turno 1): ${refused.question}`);
    expect(md).toContain('(ya no está en el log)');
    expect(md).toContain('| acme | 2 |');
    expect(md).toContain('Falta: Experiencia con Kotlin Multiplatform');
  });
});
