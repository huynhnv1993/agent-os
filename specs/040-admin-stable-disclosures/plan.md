# Implementation Plan: Giữ vị trí khi mở và thu gọn

## Summary
Measure the browser coordinates before making changes. Keep controls in fixed grid slots and render expanded content in the full-width row below. Keep native details for disclosures that already sit on their own line.

## Technical Context
The 039 styles move open group actions to a different grid column and the member source to another row. Bulk tools add border and padding only when open. These changes can move the second click away from the trigger.

## Constitution Check
No access policy, dependency, authentication, schema, bot behavior or production configuration change. Use synthetic data for pictures and only read the live service through normal navigation.

## Project Structure
Limit product changes to the web client in src/admin/web. Reuse the existing Chrome and Docker release checks.

## Component Design & Contracts
Retain semantics, a 44 px minimum hit area, visible keyboard focus, and functional disclosure content with or without a vertical scrollbar. Test narrow single-column and wide two-column layouts on both sides of the breakpoint. Avoid forced scroll or focus changes.

## Verification Plan
Record a failing baseline on the same revision as the deployed assets. Test mouse and keyboard, widths, edits, scope retention, and responsive layouts. Compare built files to the running image and verify the released page.
