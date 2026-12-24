# Member photos in short Vietnamese requests

## User scenarios and testing
A member asks the group bot for a named member's profile photo, sometimes with a short name, a reply or an @handle. The owner can ask the same question privately from a selected group in admin.

## Requirements
Recognize explicit requests such as “cho ảnh Tuấn” and “cho tôi xem hình Minh Tuấn”. Keep the difference between “ảnh” and the pronoun “anh”. Keep edits, historical images, quoted instructions, negation and general media searches outside automatic profile delivery. An explicit reference to a different group must never become a local lookup by removing the group name. Unavailable or ambiguous identities do not justify guessing. Display a handle without a fabricated display name.

## Clarification
A bare “cho ảnh” asks for an unspecified picture, even when sent in reply to another member. Require a profile keyword (such as “avatar”), an explicit relative subject (“thành viên này”), a name or a handle. Leave requests to modify, find archived images or select a different group in the ordinary pipeline.

## Success Criteria
Use synthetic group and administration requests. A successful direct Telegram request must retain its topic, verify the target against current membership, bypass inference and send at most one profile image. An admin request has no path to publish. Preserve existing consent, opt-out and source validation behavior.
