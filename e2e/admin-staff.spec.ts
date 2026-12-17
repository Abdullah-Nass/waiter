import { test, expect } from "@playwright/test";
import { login, USERS } from "./helpers";

/**
 * End-to-end admin control flow:
 *   admin logs in (lands on /staff)
 *   -> opens the "Add staff member" modal and fills it in
 *   -> the new member appears live in the staff table
 *   -> the new member signs in with those credentials in a DIFFERENT
 *      browser context and is redirected to their role's home page
 *      (KITCHEN -> /kitchen)
 *   -> a FRESH admin session (new context, logged in again) deletes
 *      the new member through the /staff UI (Delete + confirm dialog)
 *      and the row disappears.
 *
 * Why the delete uses a fresh admin login instead of the page that
 * created the member: createStaffMember calls auth.api.signUpEmail(),
 * which opens a session for the new user, and better-auth's
 * nextCookies() plugin writes that session cookie onto the server
 * action's response — i.e. onto the CREATING admin's browser. The
 * admin's session is silently replaced by the new member's, so any
 * later admin action from that same browser (verifyAdmin) fails with
 * "An unexpected error occurred" and the row stays in the table.
 * Opening the new member in a different browser doesn't prevent this
 * (the swap is on the create response, not the member's sign-in), so
 * the delete needs a context with a clean admin session.
 */
test.describe("admin control: staff management", () => {
  // Server actions + cold compile can exceed the default 5s in dev.
  test.describe.configure({ timeout: 90_000 });

  test("admin adds a staff member, sees them in the table, the new member can sign in, then that new member is deleted by admin", async ({
    browser,
    page,
  }) => {
    // Unique per run so the table assertion can't match a leftover row.
    const id = Date.now().toString(36);
    const name = `E2E Tester ${id}`;
    const email = `e2e.staff.${id}@restaurant.com`;
    const password = "E2EStaffPassword123!";
    let deleted = false;

    try {
      // --- Admin logs in and lands on /staff ---
      await login(page, USERS.admin.email, USERS.admin.password);
      await expect(page).toHaveURL(/\/en\/staff\/?$/);

      // --- Open the add-staff modal ---
      await page.getByRole("button", { name: "Add staff member" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();

      // --- Fill the form ---
      await dialog.getByLabel("Name", { exact: true }).fill(name);
      await dialog.getByLabel("Email", { exact: true }).fill(email);
      await dialog.getByLabel("Password", { exact: true }).fill(password);

      // Role is a Radix select: open the trigger and pick an option.
      // The options render in a portal outside the dialog.
      await dialog.getByRole("combobox").click();
      await page.getByRole("option", { name: "Kitchen Staff" }).click();

      // The confirm button stays disabled until the form is valid and
      // dirty (mode: "onChange"), so wait for it to enable.
      const confirm = dialog.getByRole("button", { name: "Confirm" });
      await expect(confirm).toBeEnabled();
      await confirm.click();

      // --- The new member shows up live in the staff table ---
      // (queryClient invalidation refetches the list — no page reload.)
      const row = page.getByRole("row").filter({ hasText: email });
      await expect(row).toBeVisible();
      await expect(row).toContainText(name);
      await expect(row).toContainText("KITCHEN");

      // --- Sign in with the new account in a different browser ---
      const newCtx = await browser.newContext();
      const newPage = await newCtx.newPage();
      await login(newPage, email, password);
      // KITCHEN role lands on /kitchen.
      await expect(newPage).toHaveURL(/\/en\/kitchen\/?$/);
      await newCtx.close();

      // --- Delete the new member from a FRESH admin session ---
      // (The creating page's admin session was replaced by the new
      // member's during create — see the header note.)
      const adminCtx = await browser.newContext();
      const adminPage = await adminCtx.newPage();
      await login(adminPage, USERS.admin.email, USERS.admin.password);
      await expect(adminPage).toHaveURL(/\/en\/staff\/?$/);

      const memberRow = adminPage
        .getByRole("row")
        .filter({ hasText: email });
      await expect(memberRow).toBeVisible();

      await memberRow.getByRole("button", { name: "Delete" }).click();
      const confirmDialog = adminPage.getByRole("alertdialog");
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole("button", { name: "Delete" }).click();

      // Live removal: the invalidation refetch drops the row.
      await expect(memberRow).toHaveCount(0);
      await adminCtx.close();
      deleted = true;
    } finally {
      // --- Safety net for failed runs only ---
      // On success the explicit delete step above already removed the
      // member (deleted = true). If the test died earlier with the
      // member still in the table, remove it via a fresh admin login
      // so failed runs don't accumulate staff members. Wrapped in
      // try/catch so a cleanup failure can never mask the test's
      // original error.
      if (!deleted) {
        try {
          const ctx = await browser.newContext();
          const adminPage = await ctx.newPage();
          await login(adminPage, USERS.admin.email, USERS.admin.password);
          const leftover = adminPage
            .getByRole("row")
            .filter({ hasText: email });
          if (await leftover.count()) {
            await leftover.getByRole("button", { name: "Delete" }).click();
            const dialog = adminPage.getByRole("alertdialog");
            await dialog.getByRole("button", { name: "Delete" }).click();
            await expect(leftover).toHaveCount(0, { timeout: 5_000 });
          }
          await ctx.close();
        } catch {
          // Best effort — the primary failure (if any) is what matters.
        }
      }
    }
  });
});