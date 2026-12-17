import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Fills the login form and submits it, then lets the caller
 * assert where the app redirected to.
 */
export async function login(page: Page, email: string, password: string) {
  await page.goto("/en/login");
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /log in/i }).click();
}

export const USERS = {
  admin: { email: "admin@restaurant.com", password: "AdminPassword123!" },
  waiter: { email: "waiter@restaurant.com", password: "WaiterPassword123!" },
  kitchen: { email: "kitchen@restaurant.com", password: "KitchenPassword123!" },
} as const;

/** Seeded menu item, category "Appetizers" (shown first). */
export const MENU_ITEM = "Hummus with Tahini";

export type OrderFlow = {
  kitchenCtx: BrowserContext;
  kitchenPage: Page;
  waiterCtx: BrowserContext;
  waiterPage: Page;
  /** Table number identifying the order card. */
  tableNumber: number;
  /** The kitchen board's "New Orders" (SENT) column. */
  sentColumn: Locator;
  cleanup: () => Promise<void>;
};

/**
 * Drives the full waiter checkout flow so tests start from a freshly
 * placed order (status SENT) sitting in the kitchen board's "New
 * Orders" column:
 *
 *   kitchen logs in first (its socket is then connected) -> waiter
 *   adds the seeded item, checks out with a random table number ->
 *   the order lands in the kitchen's SENT column without a reload.
 *
 * `tableNumber` defaults to a random 4-digit number. 4 digits on
 * purpose: the order-flow test picks 3-digit tables and never finishes
 * or cancels its orders, so those SENT orders stay on the kitchen
 * board forever — a 4-digit number can't collide with any of them.
 *
 * The caller owns the returned contexts and must call cleanup().
 */
export async function startOrderFlow(
  browser: Browser,
  tableNumber: number = 1000 + Math.floor(Math.random() * 9000),
): Promise<OrderFlow> {

  // --- Kitchen opens the dashboard first so its socket is connected ---
  const kitchenCtx = await browser.newContext();
  const kitchenPage = await kitchenCtx.newPage();
  await login(kitchenPage, USERS.kitchen.email, USERS.kitchen.password);
  await expect(kitchenPage).toHaveURL(/\/en\/kitchen\/?$/);

  // The SENT orders live in the blue "New Orders" column.
  const sentColumn = kitchenPage
    .locator("section")
    .filter({ hasText: "New Orders" });
  await expect(sentColumn).toBeVisible();

  // --- Waiter builds a cart and checks out ---
  const waiterCtx = await browser.newContext();
  const waiterPage = await waiterCtx.newPage();
  await login(waiterPage, USERS.waiter.email, USERS.waiter.password);
  await expect(waiterPage).toHaveURL(/\/en\/menu/);

  // Open the item drawer and add the item.
  await waiterPage.getByText(MENU_ITEM, { exact: true }).click();
  await waiterPage.getByRole("button", { name: "Add to order" }).click();

  // The floating cart shows 1 item. (Several navbar links share the
  // "Checkout order" aria-label, so scope to the fixed-position float.)
  const cartFloat = waiterPage.locator('a.fixed[aria-label="Checkout order"]');
  await expect(cartFloat).toContainText("1");
  await cartFloat.click();
  await expect(waiterPage).toHaveURL(/\/en\/checkout/);

  await waiterPage
    .getByLabel("Table Number", { exact: true })
    .fill(String(tableNumber));

  // Watch for both toasts BEFORE submitting: the kitchen toast is
  // react-hot-toast and auto-dismisses after ~2s, so polling must
  // already be running when the socket event fires.
  const kitchenToast = kitchenPage.getByText(
    `New order received for Table ${tableNumber}`,
  );
  const waiterToast = waiterPage.getByText("Order Placed");

  await waiterPage.getByRole("button", { name: "Place Order" }).click();

  // Instant notification on the kitchen screen (socket push, no reload).
  await expect(kitchenToast).toBeVisible({ timeout: 15_000 });
  // Waiter confirmation.
  await expect(waiterToast).toBeVisible();

  // The order shows up in the kitchen's "New Orders" (SENT) column.
  await expect(sentColumn).toContainText(MENU_ITEM);
  await expect(
    sentColumn.getByText(String(tableNumber), { exact: true }),
  ).toBeVisible();

  return {
    kitchenCtx,
    kitchenPage,
    waiterCtx,
    waiterPage,
    tableNumber,
    sentColumn,
    cleanup: async () => {
      await kitchenCtx.close();
      await waiterCtx.close();
    },
  };
}