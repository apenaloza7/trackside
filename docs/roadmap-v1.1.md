# garminDash — v1.1 Roadmap & Polish Ideas

Planned enhancements to layer on after v1 is running steadily on the Raspberry Pi 5:

1. **Visual Workout Step Breakdown (`WorkoutCard`)**
   - Render structured workout steps (warmup, interval repeats, pace/HR targets, cooldown) as clean visual blocks inside the approval card instead of requiring raw JSON inspection.
   - Support inline editing of interval reps, target paces/HR zones, and scheduled calendar date before tapping **Push to watch**.

2. **Tap-to-Expand Activity Details (Dashboard)**
   - Tapping any session in **Recent sessions** opens a lightweight detail drawer showing mile splits, elevation gain, max/avg HR, calories, and HR zone breakdown (cached on demand in SQLite).

3. **Multiple Saved Coach Threads**
   - Allow switching between named chat sessions (e.g., *Daily Check-ins*, *Race Block Planning*, *Shoe & Gear Tracking*) with per-thread running cost estimates and quick thread archive/delete.

4. **Pi Ops & Observability**
   - Small collapsible **System Status** sheet showing PM2 uptime, last 2 PM / 10 PM sync log history (`sync_runs`), Garmin token health, and monthly cumulative Claude API spend across cleared chats.
