# Bookings

External scheduling & appointment booking hub for DooTask (a self-hosted Cal.com / Calendly alternative for sales demos, HR interviews, technical support, and 1-on-1 consultations).

## Key Features

- **Event Types & Round-Robin Assignment**: Configure multiple booking types with custom slugs, durations (15/30/45/60/90 min), before/after buffers, daily limits, minimum notice hours, meeting channels (online link, phone, in-person), custom intake questions, and individual or automatic least-loaded round-robin host assignment.
- **Availability & Conflict Engine**: Configure weekly working hours and holiday/blocked date exceptions per member. Automatic conflict detection excludes existing bookings, buffers, and unavailable dates with timezone support (default `Asia/Shanghai`).
- **Guest Public Booking & Self-Service Management**: Login-free booking links (`/apps/bookings/b/<slug>`), transactional anti-double-booking protection, private management tokens (`/apps/bookings/manage/<token>`) for rescheduling/cancellation, standard `.ics` calendar downloads, and full `?embed=1` transparent iframe embedding with QR code & embed code generator.
- **DooTask Native Integration**: KPI overview dashboard, bot notification cards with deep links on create/reschedule/cancel, automated 15-minute pre-meeting bot reminders, one-click follow-up task creation (`addTask`), user profile cards (`openUserCard`), and two-sheet `.xlsx` Excel export.
