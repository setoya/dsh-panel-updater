/**
 * Client half of the updater bundle.
 *
 * Registers two seats against the same id so the shipped shell wires them:
 *   - `sidebar.panellist` → the glyph in the left sidebar, with a red dot while
 *     the last report holds a problem and a yellow one for a mere notice;
 *   - `main`               → the panel that id selects.
 *
 * The panel is not read-only: every row can upgrade, repair its failed Loader
 * entries, install a peer bundle it declares and lacks, and open its own about
 * page, repository, and source. Background timing is owned by the user through
 * the settings card, which saves on change.
 *
 * Every Host field is normalized before it reaches a React child: `title` and
 * `description` may be localized objects, and one raw object would blank the
 * whole panel through the slot error boundary.
 */
