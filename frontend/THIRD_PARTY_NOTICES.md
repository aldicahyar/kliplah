# Third-Party Notices (Kliplah Frontend)

This file records third-party font software and open-source libraries used by the Kliplah web frontend (`frontend/`).

## Local UI Fonts (ITF Free Font License v2.0)

The Kliplah editorial UI uses **Pasangan B** (`Erode`, `Gambetta`, `General Sans`, and `Recia`) from **Fontshare** (Indian Type Foundry). All `.woff2` binaries are downloaded intact directly from official Fontshare URLs to `frontend/public/fonts/` via `npm run setup:fonts` (`scripts/setup-fonts.mjs`) and loaded locally via `@font-face` in `src/styles/fonts.css` with zero runtime CDN requests.

### Font Families & Attribution

- **Erode** — Designed by Nikhil Ranganathan; published by Indian Type Foundry (https://www.fontshare.com/fonts/erode)
  - Files: `public/fonts/erode/Erode-Semibold.woff2` (`600`), `public/fonts/erode/Erode-Bold.woff2` (`700`)
  - Copyright © Indian Type Foundry. Licensed under the ITF Free Font License (FFL) v2.0.
- **Gambetta** — Designed by Paul Troppmair; published by Indian Type Foundry (https://www.fontshare.com/fonts/gambetta)
  - Files: `public/fonts/gambetta/Gambetta-Regular.woff2` (`400`), `public/fonts/gambetta/Gambetta-Medium.woff2` (`500`), `public/fonts/gambetta/Gambetta-Semibold.woff2` (`600`)
  - Copyright © Indian Type Foundry. Licensed under the ITF Free Font License (FFL) v2.0.
- **General Sans** — Designed by Frode Helland; published by Indian Type Foundry (https://www.fontshare.com/fonts/general-sans)
  - Files: `public/fonts/general-sans/GeneralSans-Regular.woff2` (`400`), `public/fonts/general-sans/GeneralSans-Medium.woff2` (`500`), `public/fonts/general-sans/GeneralSans-Semibold.woff2` (`600`)
  - Copyright © Indian Type Foundry. Licensed under the ITF Free Font License (FFL) v2.0.
- **Recia** — Designed by Carlos de Toro; published by Indian Type Foundry (https://www.fontshare.com/fonts/recia)
  - Files: `public/fonts/recia/Recia-Medium.woff2` (`500`), `public/fonts/recia/Recia-Semibold.woff2` (`600`), `public/fonts/recia/Recia-Bold.woff2` (`700`)
  - Copyright © Indian Type Foundry. Licensed under the ITF Free Font License (FFL) v2.0.

### ITF Free Font License (FFL) v2.0 Conditions

Full license reference: https://www.fontshare.com/licenses/itf-ffl

1. **Permitted Use (Sections 01 & 02):** Free for personal and commercial use in perpetuity. Self-hosting and embedding the unmodified Font Software in Kliplah's own application/website is permitted.
2. **No Modification (Section 02):** The `.woff2` font files must remain completely unmodified as originally provided by Fontshare (no subsetting, renaming, metadata alteration, or format conversion).
3. **No Public Redistribution (Section 02):** Raw font files may not be sold, bundled for standalone distribution, or publicly redistributed through repositories or file-sharing services. Accordingly, `frontend/public/fonts/**/*.woff2` is excluded via `.gitignore` and fetched locally per workstation from Fontshare using `scripts/setup-fonts.mjs`.

## Frontend Stack & Dependencies

### Runtime Dependencies

- **react** (`19.3.1`) — MIT License — Copyright (c) Meta Platforms, Inc. and affiliates.
- **react-dom** (`19.3.1`) — MIT License — Copyright (c) Meta Platforms, Inc. and affiliates.
- **react-router-dom** (`7.18.7`) — MIT License — Copyright (c) Remix Software Inc. & Shopify Inc.
- **@tanstack/react-query** (`5.108.4`) — MIT License — Copyright (c) Tanner Linsley.

### Development & Build Tooling

- **tailwindcss** (`4.3.5`) & **@tailwindcss/vite** (`4.3.5`) — MIT License — Copyright (c) Tailwind Labs, Inc.
- **vite** (`6.4.6`) & **@vitejs/plugin-react** (`4.7.0`) — MIT License — Copyright (c) Evan You & Vite Contributors.
- **typescript** (`5.9.3`) — Apache License 2.0 — Copyright (c) Microsoft Corporation.
- **vitest** (`3.2.7`) — MIT License — Copyright (c) Vitest Contributors.
- **jsdom** (`26.1.0`) — MIT License — Copyright (c) jsdom Contributors.
- **@testing-library/react** (`16.3.3`), **@testing-library/jest-dom** (`6.9.1`), **@testing-library/user-event** (`14.6.13`) — MIT License — Copyright (c) Testing Library Contributors.
- **@types/react** (`19.3.3`), **@types/react-dom** (`19.3.0`), & **@types/node** (`26.6.11`) — MIT License — Copyright (c) DefinitelyTyped Contributors.
- **openapi-typescript** (`7.13.0`) — MIT License — Copyright (c) Drew Powers.

### MIT License Summary (Applies to MIT-licensed Dependencies Above)

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### Apache License 2.0 Notice (TypeScript)

Licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0). See `node_modules/typescript/LICENSE.txt` for full license terms.
