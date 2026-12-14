import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXERCISE_DICTIONARY } from '@/data/defaultExerciseDictionary';
import { parseDateKey } from '@/services/analytics';
import { parseHeavyCsv } from '@/services/csvParser';
import { getExerciseDetailHistory } from '@/services/exerciseCalendarAnalytics';
import {
  buildExerciseExportFileName,
  createExerciseExport,
  generateExerciseCsv,
  generateExerciseMarkdown,
  slugifyExerciseTitle,
} from '@/services/exerciseExportService';
import { SYNTHETIC_WORKOUT_CSV } from '@/services/__tests__/sampleCsvFixture';
import type { ExerciseMapping } from '@/types/workout';

function buildMappingsMap(): Map<string, ExerciseMapping> {
  const map = new Map<string, ExerciseMapping>();
  for (const [exerciseTitle, entry] of Object.entries(DEFAULT_EXERCISE_DICTIONARY)) {
    map.set(exerciseTitle, {
      exerciseTitle,
      primaryMuscle: entry.primaryMuscle,
      secondaryMuscles: entry.secondaryMuscles,
      category: entry.category,
      isCustom: false,
      updatedAt: 0,
    });
  }
  return map;
}

function loadTestCsv(): string {
  const csvPath = path.resolve(process.cwd(), 'test_data/workout_data.csv');
  return fs.existsSync(csvPath) ? fs.readFileSync(csvPath, 'utf8') : SYNTHETIC_WORKOUT_CSV;
}

describe('exerciseExportService', () => {
  const { workouts } = parseHeavyCsv(loadTestCsv());
  const mappings = buildMappingsMap();
  const settings = {
    includeWarmup: false,
    secondaryMuscleWeight: 0.5,
    bodyWeightKg: 80,
  };
  const refDate = parseDateKey('2026-11-20');
  const exportDate = new Date(2026, 10, 20, 12, 0, 0);

  it('builds clean filenames for CSV and Markdown across periods', () => {
    expect(slugifyExerciseTitle('Chest Press (Machine)')).toBe('chest-press-machine');
    expect(slugifyExerciseTitle('Supino Inclinado — Halteres')).toBe('supino-inclinado-halteres');
    expect(slugifyExerciseTitle('   ')).toBe('exercise');

    expect(
      buildExerciseExportFileName('Chest Press (Machine)', '30d', 'csv', exportDate),
    ).toBe('chest-press-machine-last-30-days-2026-11-20.csv');

    expect(
      buildExerciseExportFileName('Pull Up (Assisted)', '3m', 'markdown', exportDate),
    ).toBe('pull-up-assisted-last-3-months-2026-11-20.md');

    expect(
      buildExerciseExportFileName('Plank', '1y', 'csv', exportDate),
    ).toBe('plank-last-year-2026-11-20.csv');

    expect(
      buildExerciseExportFileName('Plank', 'all', 'markdown', exportDate),
    ).toBe('plank-all-time-2026-11-20.md');
  });

  it('exports valid CSV respecting the selected period and warmup rules', () => {
    const title = 'Chest Press (Machine)';
    const mapping = mappings.get(title);

    const allStats = getExerciseDetailHistory(workouts, title, mapping, settings, 'all', refDate);
    const last30Stats = getExerciseDetailHistory(workouts, title, mapping, settings, '30d', refDate);

    const allCsv = generateExerciseCsv({
      detailStats: allStats,
      period: 'all',
      mapping,
      settings,
      workouts,
      referenceDate: refDate,
    });
    const last30Csv = generateExerciseCsv({
      detailStats: last30Stats,
      period: '30d',
      mapping,
      settings,
      workouts,
      referenceDate: refDate,
    });

    const parsedAll = Papa.parse<Record<string, string>>(allCsv, {
      header: true,
      skipEmptyLines: true,
    });
    const parsed30 = Papa.parse<Record<string, string>>(last30Csv, {
      header: true,
      skipEmptyLines: true,
    });

    expect(parsedAll.errors).toHaveLength(0);
    expect(parsed30.errors).toHaveLength(0);
    expect(parsedAll.data.length).toBeGreaterThan(parsed30.data.length);
    expect(parsed30.data.length).toBeGreaterThan(0);

    // Every exported row belongs to the selected exercise
    for (const row of parsed30.data) {
      expect(row.exercise_title).toBe(title);
      expect(row.primary_muscle).toBe('Chest');
      if (row.set_type === 'warmup') {
        expect(row.counted_as_working).toBe('false');
        expect(row.set_volume_kg).toBe('');
        expect(row.estimated_1rm_kg).toBe('');
      } else {
        expect(row.counted_as_working).toBe('true');
        expect(Number(row.set_volume_kg)).toBeGreaterThan(0);
        expect(Number(row.estimated_1rm_kg)).toBeGreaterThan(0);
      }
    }
  });

  it('properly escapes commas, quotes, and newlines in CSV cells', () => {
    const title = 'Bench Press';
    const mapping = mappings.get(title);
    const customDetail = getExerciseDetailHistory(
      [
        {
          id: '2026-11-20T10:00',
          contentHash: 'hash1',
          title: 'Push, "Heavy" Day',
          description: null,
          startTime: parseDateKey('2026-11-20').getTime(),
          endTime: parseDateKey('2026-11-20').getTime() + 3600_000,
          durationSeconds: 3600,
          dateKey: '2026-11-20',
          monthKey: '2026-11',
          year: 2026,
          importedAt: 0,
          updatedAt: 0,
          sets: [
            {
              rowIndex: 0,
              exerciseTitle: title,
              blockIndex: 0,
              setIndex: 0,
              setType: 'normal',
              weightKg: 80,
              reps: 8,
              distanceKm: null,
              durationSeconds: null,
              rpe: 8.5,
              supersetId: null,
              exerciseNotes: 'Paused at bottom,\nfelt "strong"',
            },
          ],
        },
      ],
      title,
      mapping,
      settings,
      '30d',
      refDate,
    );

    const csv = generateExerciseCsv({
      detailStats: customDetail,
      period: '30d',
      mapping,
      settings,
      referenceDate: refDate,
    });

    const parsed = Papa.parse<Record<string, string>>(csv, {
      header: true,
      skipEmptyLines: true,
    });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.data).toHaveLength(1);
    expect(parsed.data[0].workout_title).toBe('Push, "Heavy" Day');
    expect(parsed.data[0].exercise_notes).toBe('Paused at bottom,\nfelt "strong"');
  });

  it('exports structured Markdown tailored for AI analysis across exercise categories', () => {
    // 1. Weighted exercise
    const chestTitle = 'Chest Press (Machine)';
    const chestMapping = mappings.get(chestTitle);
    const chestStats = getExerciseDetailHistory(
      workouts,
      chestTitle,
      chestMapping,
      settings,
      '3m',
      refDate,
    );

    const chestExport = createExerciseExport('markdown', {
      detailStats: chestStats,
      period: '3m',
      mapping: chestMapping,
      settings,
      workouts,
      referenceDate: refDate,
      exportedAt: exportDate,
    });

    expect(chestExport.fileName).toBe('chest-press-machine-last-3-months-2026-11-20.md');
    expect(chestExport.mimeType).toBe('text/markdown;charset=utf-8');
    expect(chestExport.content).toContain('# Exercise Training Data: Chest Press (Machine)');
    expect(chestExport.content).toContain('**Period**: Last 3 months');
    expect(chestExport.content).toContain('## Summary Metrics & Personal Records (Selected Period)');
    expect(chestExport.content).toContain('## Session Progression (Chronological)');
    expect(chestExport.content).toContain('| Date | Workout | Working Sets | Max Weight (kg) |');
    expect(chestExport.content).toContain('## Detailed Set Log (Chronological)');

    // 2. Assisted exercise
    const assistedTitle = 'Pull Up (Assisted)';
    const assistedMapping = mappings.get(assistedTitle);
    const assistedStats = getExerciseDetailHistory(
      workouts,
      assistedTitle,
      assistedMapping,
      settings,
      'all',
      refDate,
    );

    const assistedMd = generateExerciseMarkdown({
      detailStats: assistedStats,
      period: 'all',
      mapping: assistedMapping,
      settings,
      workouts,
      referenceDate: refDate,
    });

    expect(assistedMd).toContain('Assisted Exercise Note');
    expect(assistedMd).toContain('**Lowest Assistance**');
    expect(assistedMd).toContain('Min Assist (kg)');

    // 3. Duration exercise
    const plankTitle = 'Plank';
    const plankMapping = mappings.get(plankTitle);
    const plankStats = getExerciseDetailHistory(
      workouts,
      plankTitle,
      plankMapping,
      settings,
      'all',
      refDate,
    );

    const plankMd = generateExerciseMarkdown({
      detailStats: plankStats,
      period: 'all',
      mapping: plankMapping,
      settings,
      workouts,
      referenceDate: refDate,
    });

    expect(plankMd).toContain('**Longest Single Set**');
    expect(plankMd).toContain('Total Duration (s)');
  });
});
