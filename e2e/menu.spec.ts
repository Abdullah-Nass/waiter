import { test, expect } from "@playwright/test";
import { login, USERS, MENU_ITEM } from "./helpers";

/**
 * Live menu availability:
 *   kitchen signs in, opens /menu and toggles a menu item's availability
 *   in its drawer -> the updateAvailability server action persists it
 *   and broadcasts "menu:item-availability" over socket.io -> the
 *   waiter's already-open /menu page patches its react-query cache, so
 *   an "Out of stock" badge appears on the item card with no reload.
 */
test.describe("menu availability: kitchen -> waiter", () => {
  // Two logins + server-action compilation + DB round trips.
  test.describe.configure({ timeout: 90_000 });

  test("kitchen marks a menu item out of stock and the waiter's open menu updates instantly", async ({
    browser,
  }) => {
    // --- Waiter opens /menu first so its socket listener is live --------
    const waiterCtx = await browser.newContext();
    const waiterPage = await waiterCtx.newPage();
    await login(waiterPage, USERS.waiter.email, USERS.waiter.password);
    await expect(waiterPage).toHaveURL(/\/en\/menu/);

    // Wait for the page's own socket.io handshake to complete — a
    // resource entry in the fresh page's performance timeline, which
    // appears only once the server has processed the handshake. The
    // availability patch rides that socket, so it must be connected
    // before the kitchen toggles anything.
    await waiterPage.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some((entry) => entry.name.includes("/socket.io/")),
    );

    // The item card, identified by its unique name: the card root is
    // the nearest rounded-2xl ancestor of the name heading. The
    // "Out of stock" badge only renders while the item is unavailable.
    const waiterCard = waiterPage
      .getByText(MENU_ITEM, { exact: true })
      .locator("xpath=ancestor::div[contains(@class, 'rounded-2xl')][1]");
    await expect(waiterCard).toBeVisible();
    const outOfStockBadge = waiterCard.getByText("Out of stock", {
      exact: true,
    });

    // --- Kitchen opens /menu and opens the item drawer -------------------
    const kitchenCtx = await browser.newContext();
    const kitchenPage = await kitchenCtx.newPage();
    await login(kitchenPage, USERS.kitchen.email, USERS.kitchen.password);
    // Wait for the post-login redirect to complete BEFORE navigating:
    // login() returns right after the click, and a goto during the
    // in-flight login navigation can abort it before the session cookie
    // is set (the protected layout would then bounce to /en/login).
    await expect(kitchenPage).toHaveURL(/\/en\/kitchen\/?$/);
    await kitchenPage.goto("/en/menu");
    await expect(kitchenPage).toHaveURL(/\/en\/menu/);

    await kitchenPage.getByText(MENU_ITEM, { exact: true }).click();
    const availabilitySwitch = kitchenPage.getByRole("switch");
    await expect(availabilitySwitch).toBeVisible();

    // Normalize: a previous failed run may have left the seeded item
    // out of stock (waiters can't even click unavailable items, so the
    // order-flow tests would break). If so, toggle it back on and wait
    // for the waiter's badge to clear before the real check starts.
    if (!(await availabilitySwitch.isChecked())) {
      await availabilitySwitch.click();
      await expect(outOfStockBadge).toHaveCount(0);
    }
    await expect(outOfStockBadge).toHaveCount(0);

    // --- Kitchen: available -> out of stock -------------------------------
    await availabilitySwitch.click();
    // Kitchen-side confirmation: the switch flips (optimistic update).
    await expect(availabilitySwitch).not.toBeChecked();

    // --- Waiter: the badge appears live, no reload ------------------------
    // The socket patch re-renders the card with the badge while the
    // waiter's page sits on the same URL it had before.
    await expect(outOfStockBadge).toBeVisible();
    expect(waiterPage.url()).toMatch(/\/en\/menu/);

    // --- Restore: toggle back so the seeded item stays orderable ----------
    await availabilitySwitch.click();
    await expect(availabilitySwitch).toBeChecked();
    await expect(outOfStockBadge).toHaveCount(0);

    await kitchenCtx.close();
    await waiterCtx.close();
  });
});