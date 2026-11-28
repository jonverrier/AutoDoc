// Copyright (c) 2025, 2026 Jon Verrier

// ===Start StrongAI Generated Comment (20250110)===
// This module sends reminders for upcoming workouts. WorkoutNotifier looks up the next workout
// through WorkoutService and formats a short reminder message for a notification channel.
// ===End StrongAI Generated Comment===

import { IWorkout, WorkoutService } from './WorkoutService';

/** A channel that can deliver a text notification. */
export interface INotificationChannel {
   send(recipient: string, message: string): Promise<void>;
}

/** Sends workout reminders through a notification channel. */
export class WorkoutNotifier {
   constructor(
      private readonly service: WorkoutService,
      private readonly channel: INotificationChannel
   ) {}

   /**
    * Sends a reminder for the given workout to a recipient.
    * @param recipient - Who to notify
    * @param workoutId - Workout to remind them about
    */
   async remind(recipient: string, workoutId: string): Promise<void> {
      const workout = await this.service.getWorkout(workoutId);
      await this.channel.send(recipient, formatReminder(workout));
   }
}

/**
 * Formats the reminder text for a workout.
 * @param workout - Workout to describe
 */
export function formatReminder(workout: IWorkout): string {
   return `Reminder: ${workout.title} on ${workout.scheduledDate}`;
}
