# Plan
Extend the existing archive sender scan with per-calendar-day counts; reuse the same bounded scan instead of reading the archive again. Expose whether each branch profile came from bot interactions or archive analysis. A focused frontend renderer computes the summary and renders the table, traceable topic list and accessible SVG chart from the returned evidence.

Trade-off: observed activity is affected by collection coverage. The interface compares observed samples, not total Telegram activity, and does not infer behavioral change from missing archive records.
