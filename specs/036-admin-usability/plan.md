# Plan and clarification

Use the existing constitution and DESIGN.md. Keep the no-build browser modules, Vietnamese content and emerald palette. Compare rendered Chrome pages with synthetic records before and after. Separate ordinary browsing from group-changing operations. Use scoped DOM updates where possible and no external assets. Preserve the existing Telegram bot version as the rollback image. Changes to data, publishing policy, inference, packages and Git history are outside this UI pass.

## Missing identity and draft checks
Use the name and Telegram handle if available, then a handle alone or the existing saved name, then a neutral label and ID. Reuse only the selected group's verified data. Let the owner filter the current page by name, handle or ID and retain the original pagination. Check partial responses, missing avatars, unavailable profiles, group changes and typing during an in-flight request using synthetic records. No group posting, new API or storage changes.

## Preview checks
Use a synthetic portrait and wide landscape from a browser canvas. Simulate a failed request and a retry inside the dialog. Change the active scope and navigate back with an image response pending. The old image, caption and link must be cleared, even after a delayed response arrives. Check the position of keyboard focus, the aspect ratio and dialog width in both mobile orientations.
