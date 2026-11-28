/**
 * @module ScheduleCalculator
 * Works out which days of a training block are rest days and spreads workouts
 * across the remaining days. Written by hand; AutoDoc must keep this text.
 *
 * @see WorkoutService
 * @example
 * ```ts
 * @trainingBlock({ weeks: 4 })
 * const days = planDays(new Date('2026-01-05'), 4, 2);
 * ```
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { IWorkout, WorkoutService } from './WorkoutService';

/** Number of days in a week. */
const DAYS_PER_WEEK = 7;

/** A planned day in a training block. */
export interface IPlannedDay {
   date: Date;
   isRestDay: boolean;
   workout: IWorkout | null;
}

/**
 * Returns the days of a training block, marking rest days evenly through each week.
 * @param start - First day of the block
 * @param weeks - Number of weeks in the block
 * @param restDaysPerWeek - Rest days per week
 */
export function planDays(start: Date, weeks: number, restDaysPerWeek: number): IPlannedDay[] {
   const days: IPlannedDay[] = [];
   const restInterval = Math.max(1, Math.floor(DAYS_PER_WEEK / Math.max(1, restDaysPerWeek)));
   for (let i = 0; i < weeks * DAYS_PER_WEEK; i++) {
      const date = new Date(start.getTime());
      date.setDate(start.getDate() + i);
      days.push({ date, isRestDay: (i + 1) % restInterval === 0, workout: null });
   }
   return days;
}

/**
 * Assigns workouts from the service to the non-rest days of a plan, in date order.
 * @param days - Plan from planDays()
 * @param service - Source of workouts
 */
export async function assignWorkouts(days: IPlannedDay[], service: WorkoutService): Promise<IPlannedDay[]> {
   const trainingDays = days.filter(day => !day.isRestDay);
   if (trainingDays.length === 0) return days;
   const from = trainingDays[0].date.toISOString().slice(0, 10);
   const to = trainingDays[trainingDays.length - 1].date.toISOString().slice(0, 10);
   const workouts = await service.listWorkoutsForPeriod(from, to);
   trainingDays.forEach((day, index) => {
      day.workout = workouts[index % Math.max(1, workouts.length)] ?? null;
   });
   return days;
}
