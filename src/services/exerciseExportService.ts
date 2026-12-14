import { getPeriodBounds, getReferenceDate } from '@/services/analytics';
import {
  calculateEstimated1RM,
  calculateSetVolumeKg,
  isSetCounted,
  type CalcSettings,
} from '@/services/calculations';
import type { ExerciseDetailStats } from '@/services/exerciseCalendarAnalytics';
import type { ExerciseMapping, PeriodFilter, Workout, WorkoutSet } from '@/types/workout';

export type ExerciseExportFormat = 'csv' | 'markdown';

const PERIOD_LABELS: Record<PeriodFilter, { label: string; slug: string }> = {
  '30d': { label: 'Last 30 days', slug: 'last-30-days' },
  '3m': { label: 'Last 3 months', slug: 'last-3-months' },
  '1y': { label: 'Last year', slug: 'last-year' },
  all: { label: 'All time', slug: 'all-time' },
};

const CATEGORY_LABELS: Record<ExerciseDetailStats['category'], string> = {
  weighted: 'Weighted',
  bodyweight: 'Bodyweight',
  assisted: 'Assisted',
  duration: 'Isometric / Duration',
  cardio: 'Cardio',
};

export interface ExerciseExportInput {
  detailStats: ExerciseDetailStats;
  period: PeriodFilter;
  mapping: ExerciseMapping | undefined;
  settings: CalcSettings;
  workouts?: Workout[];
  referenceDate?: Date;
  exportedAt?: Date;
}

export function slugifyExerciseTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'exercise';
}

export function buildExerciseExportFileName(
  exerciseTitle: string,
  period: PeriodFilter,
  format: ExerciseExportFormat,
  exportedAt: Date = new Date(),
): string {
  const titleSlug = slugifyExerciseTitle(exerciseTitle);
  const periodSlug = PERIOD_LABELS[period].slug;
  const dateStamp = `${exportedAt.getFullYear()}-${String(exportedAt.getMonth() + 1).padStart(2, '0')}-${String(exportedAt.getDate()).padStart(2, '0')}`;
  const ext = format === 'csv' ? 'csv' : 'md';
  return `${titleSlug}-${periodSlug}-${dateStamp}.${ext}`;
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatNumber(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return String(val);
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatSetTag(set: WorkoutSet): string {
  switch (set.setType) {
    case 'warmup':
      return 'W';
    case 'dropset':
      return 'D';
    case 'failure':
      return 'F';
    default:
      return `#${set.setIndex + 1}`;
  }
}

function formatSetPerformance(set: WorkoutSet, isAssisted: boolean): string {
  const parts: string[] = [];
  if (set.weightKg !== null && set.reps !== null) {
    parts.push(
      isAssisted
        ? `${set.weightKg} kg assist × ${set.reps} reps`
        : `${set.weightKg} kg × ${set.reps} reps`,
    );
  } else if (set.weightKg !== null) {
    parts.push(isAssisted ? `${set.weightKg} kg assist` : `${set.weightKg} kg`);
  } else if (set.reps !== null) {
    parts.push(`${set.reps} reps`);
  }

  if (set.durationSeconds !== null && set.durationSeconds > 0) {
    parts.push(`${set.durationSeconds}s`);
  }
  if (set.distanceKm !== null && set.distanceKm > 0) {
    parts.push(`${set.distanceKm} km`);
  }

  return parts.length > 0 ? parts.join(' · ') : '—';
}

function getDateRangeText(input: ExerciseExportInput): string {
  const sessions = input.detailStats.sessionsChronological;
  if (input.period === 'all') {
    if (sessions.length === 0) return 'All time (no sessions)';
    const first = sessions[0].dateKey;
    const last = sessions[sessions.length - 1].dateKey;
    return first === last ? `${first}` : `${first} to ${last}`;
  }

  const ref = input.referenceDate ?? getReferenceDate(input.workouts ?? []);
  const bounds = getPeriodBounds(input.period, ref);
  if (bounds.currentStartKey) {
    return `${bounds.currentStartKey} to ${bounds.currentEndKey}`;
  }
  return bounds.currentLabel;
}

/**
 * Generates an RFC 4180 CSV containing every set for the selected exercise in the selected period,
 * enriched with per-set and per-session calculated metrics.
 */
export function generateExerciseCsv(input: ExerciseExportInput): string {
  const { detailStats, mapping, settings } = input;

  const headers = [
    'date',
    'workout_title',
    'exercise_title',
    'category',
    'primary_muscle',
    'secondary_muscles',
    'block_index',
    'set_index',
    'set_type',
    'counted_as_working',
    'weight_kg',
    'reps',
    'distance_km',
    'duration_seconds',
    'rpe',
    'set_volume_kg',
    'estimated_1rm_kg',
    'session_working_sets',
    'session_volume_kg',
    'session_best_1rm_kg',
    'session_avg_rpe',
    'superset_id',
    'exercise_notes',
  ];

  const rows: string[] = [headers.join(',')];
  const secondaryMusclesText = detailStats.secondaryMuscles.join('; ');

  for (const session of detailStats.sessionsChronological) {
    for (const set of session.allSets) {
      const counted = isSetCounted(set, settings);
      const setVolumeKg = counted
        ? Math.round(calculateSetVolumeKg(set, mapping, settings) * 10) / 10
        : null;
      const est1rm = counted
        ? calculateEstimated1RM(set.weightKg, set.reps, detailStats.isAssisted)
        : null;

      const values = [
        session.dateKey,
        session.workoutTitle,
        detailStats.exerciseTitle,
        detailStats.category,
        detailStats.primaryMuscle ?? '',
        secondaryMusclesText,
        set.blockIndex,
        set.setIndex,
        set.setType,
        counted,
        formatNumber(set.weightKg),
        formatNumber(set.reps),
        formatNumber(set.distanceKm),
        formatNumber(set.durationSeconds),
        formatNumber(set.rpe),
        formatNumber(setVolumeKg),
        formatNumber(est1rm),
        session.countedSetCount,
        session.sessionVolumeKg,
        formatNumber(session.bestEstimated1RM),
        formatNumber(session.avgRpe),
        set.supersetId ?? '',
        set.exerciseNotes ?? '',
      ];

      rows.push(values.map(escapeCsvCell).join(','));
    }
  }

  return `${rows.join('\n')}\n`;
}

/**
 * Generates a structured Markdown report tailored for AI / LLM training analysis.
 */
export function generateExerciseMarkdown(input: ExerciseExportInput): string {
  const { detailStats, period, mapping, settings } = input;
  const sessions = detailStats.sessionsChronological;
  const periodLabel = PERIOD_LABELS[period].label;
  const dateRange = getDateRangeText(input);
  const categoryLabel = CATEGORY_LABELS[detailStats.category];
  const isDurationOrCardio =
    detailStats.category === 'duration' || detailStats.category === 'cardio';
  const isPureBodyweight =
    detailStats.category === 'bodyweight' && detailStats.prMaxWeightKg === null;

  const lines: string[] = [];

  lines.push(`# Exercise Training Data: ${detailStats.exerciseTitle}`);
  lines.push('');
  lines.push('## Context & Metadata');
  lines.push(`- **Period**: ${periodLabel} (${dateRange})`);
  lines.push(`- **Category**: ${categoryLabel}`);
  lines.push(`- **Primary Muscle**: ${detailStats.primaryMuscle ?? 'Unmapped'}`);
  if (detailStats.secondaryMuscles.length > 0) {
    lines.push(`- **Secondary Muscles**: ${detailStats.secondaryMuscles.join(', ')}`);
  }
  lines.push(`- **Warmup Sets Included in Metrics**: ${settings.includeWarmup ? 'Yes' : 'No'}`);
  lines.push(
    `- **Body Weight Setting**: ${settings.bodyWeightKg !== null ? `${settings.bodyWeightKg} kg` : 'Not set'}`,
  );
  lines.push(`- **Sessions Logged**: ${detailStats.totalSessions}`);
  lines.push(`- **Counted Working Sets**: ${detailStats.totalCountedSets}`);
  if (detailStats.isAssisted) {
    lines.push(
      '- **Assisted Exercise Note**: Weight values represent counterweight assistance in kg; lower assistance means greater difficulty/strength.',
    );
  }
  lines.push('');

  lines.push('## Summary Metrics & Personal Records (Selected Period)');
  if (detailStats.isAssisted) {
    lines.push(
      `- **Lowest Assistance**: ${detailStats.prLowestAssistanceKg !== null ? `${detailStats.prLowestAssistanceKg} kg` : 'N/A'}`,
    );
  } else if (isDurationOrCardio) {
    lines.push(
      `- **Longest Single Set**: ${detailStats.prMaxDurationSeconds !== null ? `${detailStats.prMaxDurationSeconds}s` : 'N/A'}`,
    );
  } else if (detailStats.prMaxWeightKg !== null) {
    lines.push(`- **Best Weight**: ${detailStats.prMaxWeightKg} kg`);
  }
  if (detailStats.prMaxReps !== null) {
    lines.push(`- **Best Reps (Single Set)**: ${detailStats.prMaxReps} reps`);
  }
  if (detailStats.prBest1RM !== null) {
    lines.push(`- **Best Estimated 1RM (Epley)**: ${detailStats.prBest1RM} kg`);
  }
  lines.push(
    `- **Best Session Volume**: ${detailStats.prBestVolumeKg > 0 ? `${detailStats.prBestVolumeKg} kg` : 'N/A'}`,
  );
  lines.push(
    `- **Average RPE**: ${detailStats.overallAvgRpe !== null ? detailStats.overallAvgRpe : 'N/A'}`,
  );

  if (sessions.length >= 2) {
    const first = sessions[0];
    const latest = sessions[sessions.length - 1];
    const deltas: string[] = [];

    if (
      detailStats.isAssisted &&
      first.minAssistanceKg !== null &&
      latest.minAssistanceKg !== null
    ) {
      const diff = Math.round((latest.minAssistanceKg - first.minAssistanceKg) * 10) / 10;
      const sign = diff > 0 ? '+' : '';
      deltas.push(
        `Min Assistance ${first.minAssistanceKg} kg -> ${latest.minAssistanceKg} kg (${sign}${diff} kg)`,
      );
    } else if (isDurationOrCardio) {
      const diff = latest.totalDurationSeconds - first.totalDurationSeconds;
      const sign = diff > 0 ? '+' : '';
      deltas.push(
        `Total Duration ${first.totalDurationSeconds}s -> ${latest.totalDurationSeconds}s (${sign}${diff}s)`,
      );
    } else if (isPureBodyweight && first.maxReps !== null && latest.maxReps !== null) {
      const diff = latest.maxReps - first.maxReps;
      const sign = diff > 0 ? '+' : '';
      deltas.push(`Max Reps ${first.maxReps} -> ${latest.maxReps} (${sign}${diff})`);
    } else if (first.maxWeightKg !== null && latest.maxWeightKg !== null) {
      const diff = Math.round((latest.maxWeightKg - first.maxWeightKg) * 10) / 10;
      const sign = diff > 0 ? '+' : '';
      deltas.push(
        `Max Weight ${first.maxWeightKg} kg -> ${latest.maxWeightKg} kg (${sign}${diff} kg)`,
      );
    }

    if (first.bestEstimated1RM !== null && latest.bestEstimated1RM !== null) {
      const diff = Math.round((latest.bestEstimated1RM - first.bestEstimated1RM) * 10) / 10;
      const sign = diff > 0 ? '+' : '';
      deltas.push(
        `Est. 1RM ${first.bestEstimated1RM} kg -> ${latest.bestEstimated1RM} kg (${sign}${diff} kg)`,
      );
    }

    if (first.sessionVolumeKg > 0 || latest.sessionVolumeKg > 0) {
      const diff = latest.sessionVolumeKg - first.sessionVolumeKg;
      const sign = diff > 0 ? '+' : '';
      deltas.push(
        `Session Volume ${first.sessionVolumeKg} kg -> ${latest.sessionVolumeKg} kg (${sign}${diff} kg)`,
      );
    }

    if (deltas.length > 0) {
      lines.push(
        `- **First vs Latest Session (${first.dateKey} -> ${latest.dateKey})**: ${deltas.join(' | ')}`,
      );
    }
  }
  lines.push('');

  lines.push('## Session Progression (Chronological)');
  if (sessions.length === 0) {
    lines.push('No sessions recorded for this exercise in the selected period.');
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  const primaryColHeader = detailStats.isAssisted
    ? 'Min Assist (kg)'
    : isDurationOrCardio
      ? 'Total Duration (s)'
      : isPureBodyweight
        ? 'Max Reps'
        : 'Max Weight (kg)';

  lines.push(
    `| Date | Workout | Working Sets | ${primaryColHeader} | Session Volume (kg) | Best Est. 1RM (kg) | Avg RPE |`,
  );
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: |');

  for (const session of sessions) {
    const primaryVal = detailStats.isAssisted
      ? (session.minAssistanceKg ?? '—')
      : isDurationOrCardio
        ? session.totalDurationSeconds > 0
          ? session.totalDurationSeconds
          : '—'
        : isPureBodyweight
          ? (session.maxReps ?? '—')
          : (session.maxWeightKg ?? '—');

    lines.push(
      `| ${session.dateKey} | ${escapeMarkdownCell(session.workoutTitle)} | ${session.countedSetCount} | ${primaryVal} | ${session.sessionVolumeKg > 0 ? session.sessionVolumeKg : '—'} | ${session.bestEstimated1RM ?? '—'} | ${session.avgRpe ?? '—'} |`,
    );
  }
  lines.push('');

  lines.push('## Detailed Set Log (Chronological)');
  for (const session of sessions) {
    lines.push(`### ${session.dateKey} — ${session.workoutTitle}`);
    const summaryParts: string[] = [`${session.countedSetCount} working sets`];
    if (session.sessionVolumeKg > 0) summaryParts.push(`Volume: ${session.sessionVolumeKg} kg`);
    if (session.bestEstimated1RM !== null) {
      summaryParts.push(`Best Est. 1RM: ${session.bestEstimated1RM} kg`);
    }
    if (session.avgRpe !== null) summaryParts.push(`Avg RPE: ${session.avgRpe}`);
    lines.push(`*${summaryParts.join(' | ')}*`);

    const notesSet = new Set<string>();
    for (const set of session.allSets) {
      const counted = isSetCounted(set, settings);
      const perf = formatSetPerformance(set, detailStats.isAssisted);
      const rpePart = set.rpe !== null ? ` @ RPE ${set.rpe}` : '';
      const est1rm = counted
        ? calculateEstimated1RM(set.weightKg, set.reps, detailStats.isAssisted)
        : null;
      const setVol = counted
        ? Math.round(calculateSetVolumeKg(set, mapping, settings) * 10) / 10
        : 0;
      const extras: string[] = [];
      if (est1rm !== null) extras.push(`Est. 1RM: ${est1rm} kg`);
      if (setVol > 0) extras.push(`Vol: ${setVol} kg`);
      if (set.supersetId) extras.push(`Superset ${set.supersetId}`);
      const extraText = extras.length > 0 ? ` (${extras.join(', ')})` : '';

      lines.push(`- \`${formatSetTag(set)}\` [${set.setType}]: ${perf}${rpePart}${extraText}`);
      if (set.exerciseNotes) {
        notesSet.add(set.exerciseNotes);
      }
    }

    if (notesSet.size > 0) {
      lines.push(`- **Notes**: ${[...notesSet].join(' | ')}`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function createExerciseExport(
  format: ExerciseExportFormat,
  input: ExerciseExportInput,
): { content: string; fileName: string; mimeType: string } {
  const fileName = buildExerciseExportFileName(
    input.detailStats.exerciseTitle,
    input.period,
    format,
    input.exportedAt,
  );

  if (format === 'csv') {
    return {
      content: generateExerciseCsv(input),
      fileName,
      mimeType: 'text/csv;charset=utf-8',
    };
  }

  return {
    content: generateExerciseMarkdown(input),
    fileName,
    mimeType: 'text/markdown;charset=utf-8',
  };
}
