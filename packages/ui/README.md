# @mempengy/ui

The Preact window.

See ARCHITECTURE.md, "Repository layout", for what this package may import.

The cloud footer uses the same account menu on Desktop and web, showing the signed-in user's display name, initials and connection status. Its subtitle prefers the account email, then the mapped username, then the user ID; the menu shows the server. Desktop keeps the local footer when a local workspace is selected. First-run setup suggests the cloud display name when the profile has no saved name; the person can edit it. Desktop keeps a separate profile for each connected cloud.
