# Changelog

## 0.1.0

- Initial release of Bookings (Enterprise External Scheduling & Appointment Hub):
  - Event types with individual and round-robin team host assignment, buffers, daily limits, minimum notice hours, meeting channels, custom questions, QR code sharing, and iframe embed code generator.
  - Per-user weekly working hours and exception/blocked date availability engine with timezone support (`Asia/Shanghai` default).
  - Login-free guest booking page (`/apps/bookings/b/<slug>`) and private self-service manage page (`/apps/bookings/manage/<token>`) with transactional double-booking prevention, `.ics` calendar download, and full `?embed=1` iframe mode.
  - Internal booking dashboard with interactive KPI cards, DooTask bot cards and automated 15-minute pre-meeting reminders, one-click `addTask` follow-up creation, `openUserCard` host cards, and two-sheet `.xlsx` Excel export.
