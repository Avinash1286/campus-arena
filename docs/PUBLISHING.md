# Campus Arena release checklist

This is a local development project. No public build or external repository has been created.

- [ ] Review the [permission checklist](PERMISSIONS.md) and document clearance for the intended distribution. The source history contains the original assets. Publishing the history may redistribute them even after edits to the latest version.
- [ ] Keep [third-party notices](../THIRD_PARTY_NOTICES.txt) with the distributed game. The offline walk embeds the text in the HTML. Both web builds copy the full text.
- [ ] Run `npm run build` and `npm test` from a fresh checkout. Check the menu and both modes on real WebGL hardware. Test the license link, touch layout and visibility fallback.
- [ ] Stage only the three intended routes. The development server maps `/` to `dist/arena/`, `/passport/` to `dist/campus-passport/` and `/walk/` to `build/walk/index.html`. Never serve the project root.
- [ ] Check the deployment domain, metadata, privacy terms and support contacts. The [upstream publishing guide](upstream/PUBLISHING.md) describes a different product.
