# Caribex change reporting

For every authorized web or mobile commit, add its reference and a plain-English summary to `lib/admin-updates.ts`. Preserve previous history, use Honduras dates, and distinguish committed source, in-progress builds, and published releases. Group related changes if every commit reference remains represented. Include the reporting commit itself using a descriptive self-reference rather than predicting a commit hash.

Every Android production publication must refresh `/api/mobile-version` notes for the exact signed APK version and Android code. Include the corresponding Admin Updates release entry. Verify APK checksum, signing certificate, package identity, forward and rollback compatibility, and live download behavior before claiming publication. Do not attach new release notes to old version-history entries.

Preserve server-side permissions, audit behavior, workflow safeguards, and database integrity. Production database changes require explicit authorization. Never commit local environment files, service credentials, signing credentials, or keystores.
