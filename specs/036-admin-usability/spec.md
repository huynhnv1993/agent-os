# Owner console navigation and usability

## User scenarios and testing
A Vietnamese-speaking owner moves from a group to messages, profiles, saved media or chat, and checks whether the data is current. A second path covers diagnostics, retrieval, knowledge, workflows, collection and jobs on a phone.

## Requirements
Review each existing surface. Keep the selected scope explicit. Preserve read-only chat and all publication gates. Improve navigation, task discovery and comprehension with keyboard and mobile support. Avoid losing drafts or repeating costly actions. Retain existing API, storage and workflow contracts.

## Success criteria
Exercise all 13 views at 375, 768, 1024 and 1440 CSS pixels with synthetic data. Check browser history, relevant content states, changing groups, visible labels, keyboard focus, mobile reachability, and safe read-only behavior. Verify chat regressions separately. Keep a second question typed during submission. Restore each group’s own draft and pending result if scope changes before acceptance. Allow local filtering of the visible member page by name, handle or ID. Handle missing names, photos and analysis independently. Support a keyboard-accessible in-page image preview for member profiles, chat and saved media. Use the original scoped endpoint. Closing or changing group clears the preview. Keep an explicit new-tab link. At 375 × 812 the initial chat must offer the question field and send button in the first viewport. A single-group shortcut can start an avatar question without submitting a request, and selecting another group must keep its own draft and keyboard focus.
