# Menu focus fixture

The real Circle, trip crew, mini profile card, Buddy profile and Buddy home screens, with made-up
people and simulated responses. No account, backend or real report is involved. It is not part of
the app: nothing imports it, and the leading dot keeps it out of routing and type checks.

    sh .qa/menu-focus/build.sh android /path/to/output

Load the bundle in a development client or Expo Go that matches the project's Expo SDK. The build
stops if the stubs are missing or if a live block, mute, restrict or report route is present.

| Person | Result |
|---|---|
| Ana, Ben, Cy | Succeeds after 0.3 s |
| Rex | Refused after 0.3 s |
| Sol | Succeeds after 12 s |
| Rolf | Refused after 12 s |

"Leave later" opens another screen after 9 s and "Back later" goes back after 9 s. The "Script"
buttons press the real controls with fixed timing. "Control push" changes screens without using a
menu, to separate platform behaviour from menu behaviour.

Successful blocks and mutes retire cached content exactly as the real services do. Keep that: without
it, the fixture hides a menu that is rebuilt in the middle of an action.

Checklist: `docs/accessibility/user-menu-screen-reader-checklist.md`.
