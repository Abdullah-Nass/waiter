import { test, expect } from "@playwright/test";
import { startOrderFlow, MENU_ITEM } from "./helpers";

/**
 * End-to-end order flow:
 *   waiter adds an item to the cart and checks out
 *   -> kitchen user (already on /kitchen) gets an instant toast
 *   -> the order lands in the "New Orders" column (status SENT)
 *      without any page reload.
 */
test.describe("order flow: waiter -> kitchen", () => {
  // Two logins + server-action compilation + DB round trips.
  test.describe.configure({ timeout: 90_000 });

  test("waiter checks out and the order appears instantly in the kitchen SENT column with a toast", async ({
    browser,
  }) => {
    // Unique per run so the assertion can't match an older order.
    // 3-digit table on purpose: this test never finishes or cancels its
    // order, so the SENT card stays on the kitchen board forever — the
    // helper's 4-digit default can't collide with any of them.
    const tableNumber = 100 + Math.floor(Math.random() * 900);
    // startOrderFlow drives both logins, the checkout, and asserts the
    // toasts and the SENT-column contents.
    const { kitchenPage, cleanup } = await startOrderFlow(browser, tableNumber);

    // The kitchen page was never reloaded — prove the update was live.
    expect(kitchenPage.url()).toMatch(/\/en\/kitchen/);

    await cleanup();
  });
});

/**
 * Status changes on freshly placed orders:
 *   1. Kitchen: SENT -> IN_PROGRESS -> CANCELLED — the card moves live
 *      between columns (socket push -> react-query refetch, no reload);
 *      cancelled orders render in no column, so they leave the board.
 *      The same test then covers the waiter side: the waiter places a
 *      second order and cancels their own SENT order from /my-orders —
 *      it leaves both /my-orders and /kitchen live.
 *   2. Kitchen + waiter: SENT -> IN_PROGRESS -> READY -> SERVED — a
 *      READY order shows up on the waiter's /my-orders with a "Served"
 *      button; serving it removes the order from both boards.
 */
test.describe("order flow: status changes", () => {
  // Two logins + server-action compilation + DB round trips.
  test.describe.configure({ timeout: 90_000 });

  test("kitchen moves a SENT order to In Progress, then cancels it", async ({
    browser,
  }) => {
    const { kitchenPage, waiterPage, tableNumber, sentColumn, cleanup } =
      await startOrderFlow(browser);

    const inProgressColumn = kitchenPage
      .locator("section")
      .filter({ hasText: "In Progress Orders" });

    // --- SENT -> IN_PROGRESS -----------------------------------------
    // Locate this order's card via its unique table number. The status
    // buttons' accessible names are their aria-labels from the
    // metadata.statusBtn translation ("Set order to IN_PROGRESS"),
    // which override the visible button text.
    const sentCard = sentColumn
      .getByText(String(tableNumber), { exact: true })
      .locator("xpath=ancestor::li[1]");

    await sentCard
      .getByRole("button", { name: "Set order to IN_PROGRESS" })
      .click();

    // Live update (socket -> react-query refetch): the order leaves
    // "New Orders" and lands in "In Progress Orders" without a reload.
    await expect(
      inProgressColumn.getByText(String(tableNumber), { exact: true }),
    ).toBeVisible();
    await expect(
      sentColumn.getByText(String(tableNumber), { exact: true }),
    ).toHaveCount(0);

    // --- CANCELLED ----------------------------------------------------
    // Cancel the same order from its new column.
    const inProgressCard = inProgressColumn
      .getByText(String(tableNumber), { exact: true })
      .locator("xpath=ancestor::li[1]");
    await inProgressCard
      .getByRole("button", { name: "Set order to CANCELLED" })
      .click();

    // CANCELLED orders render in no column, so the order leaves the
    // entire board after the live refetch.
    await expect(
      kitchenPage.getByText(String(tableNumber), { exact: true }),
    ).toHaveCount(0);

    // The kitchen page was never reloaded — prove both updates were live.
    expect(kitchenPage.url()).toMatch(/\/en\/kitchen/);

    // --- Waiter cancels their own SENT order -----------------------------
    // Place a second order (the first one is gone now), then cancel it
    // from the waiter's /my-orders page.
    const secondTable = 1000 + Math.floor(Math.random() * 9000);
    await waiterPage.goto("/en/menu");
    await waiterPage.getByText(MENU_ITEM, { exact: true }).click();
    await waiterPage.getByRole("button", { name: "Add to order" }).click();

    const cartFloat = waiterPage.locator('a.fixed[aria-label="Checkout order"]');
    await expect(cartFloat).toContainText("1");
    await cartFloat.click();
    await expect(waiterPage).toHaveURL(/\/en\/checkout/);

    await waiterPage
      .getByLabel("Table Number", { exact: true })
      .fill(String(secondTable));
    await waiterPage.getByRole("button", { name: "Place Order" }).click();

    // The second order reaches the kitchen board live (SENT column).
    await expect(
      sentColumn.getByText(String(secondTable), { exact: true }),
    ).toBeVisible();

    // The waiter's socket (room waiter:<id>) must be connected before
    // the cancel click: StatusBtn has no onSuccess refetch, so the
    // statusChanged socket push is the only thing that updates
    // /my-orders. Wait for the page's own socket.io handshake — a
    // resource entry in the fresh page's performance timeline, which
    // appears only once the server has processed the handshake.
    await waiterPage.goto("/en/my-orders");
    await waiterPage.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some((entry) => entry.name.includes("/socket.io/")),
    );

    // The order sits in the waiter's "New Orders" (SENT) column — the
    // only column where the waiter sees a Cancel button.
    const myOrdersSentColumn = waiterPage
      .locator("section")
      .filter({ hasText: "New Orders" });
    const waiterCard = myOrdersSentColumn
      .getByText(String(secondTable), { exact: true })
      .locator("xpath=ancestor::li[1]");
    await expect(waiterCard).toBeVisible();

    await waiterCard
      .getByRole("button", { name: "Set order to CANCELLED" })
      .click();

    // CANCELLED leaves both boards live: /my-orders via the waiter's
    // own statusChanged push, /kitchen via order:updated — no reloads.
    await expect(
      waiterPage.getByText(String(secondTable), { exact: true }),
    ).toHaveCount(0);
    await expect(
      kitchenPage.getByText(String(secondTable), { exact: true }),
    ).toHaveCount(0);
    expect(waiterPage.url()).toMatch(/\/en\/my-orders/);

    await cleanup();
  });

  test("kitchen readies an order; the waiter serves it and it leaves both boards", async ({
    browser,
  }) => {
    const { kitchenPage, waiterPage, tableNumber, sentColumn, cleanup } =
      await startOrderFlow(browser);

    const inProgressColumn = kitchenPage
      .locator("section")
      .filter({ hasText: "In Progress Orders" });
    const kitchenReadyColumn = kitchenPage
      .locator("section")
      .filter({ hasText: "Ready Orders" });

    // --- Waiter opens their orders page early ---------------------------
    // The navbar socket (room waiter:<id>) connects on load, so the
    // kitchen's status changes reach this page live. The waiter's own
    // SENT order is already there, in the "New Orders" column.
    await waiterPage.goto("/en/my-orders");
    const myOrdersSentColumn = waiterPage
      .locator("section")
      .filter({ hasText: "New Orders" });
    await expect(
      myOrdersSentColumn.getByText(String(tableNumber), { exact: true }),
    ).toBeVisible();

    // --- Kitchen: SENT -> IN_PROGRESS -> READY ---------------------------
    const sentCard = sentColumn
      .getByText(String(tableNumber), { exact: true })
      .locator("xpath=ancestor::li[1]");
    await sentCard
      .getByRole("button", { name: "Set order to IN_PROGRESS" })
      .click();
    await expect(
      inProgressColumn.getByText(String(tableNumber), { exact: true }),
    ).toBeVisible();

    const inProgressCard = inProgressColumn
      .getByText(String(tableNumber), { exact: true })
      .locator("xpath=ancestor::li[1]");
    await inProgressCard
      .getByRole("button", { name: "Set order to READY" })
      .click();
    await expect(
      kitchenReadyColumn.getByText(String(tableNumber), { exact: true }),
    ).toBeVisible();
    await expect(
      inProgressColumn.getByText(String(tableNumber), { exact: true }),
    ).toHaveCount(0);

    // --- Waiter: the READY order shows on /my-orders ---------------------
    // Live (socket -> react-query refetch): the order lands in the
    // green "Ready Orders" column with a "Served" button.
    const myOrdersReadyColumn = waiterPage
      .locator("section")
      .filter({ hasText: "Ready Orders" });
    const waiterCard = myOrdersReadyColumn
      .getByText(String(tableNumber), { exact: true })
      .locator("xpath=ancestor::li[1]");
    await expect(waiterCard).toBeVisible();
    await expect(
      waiterCard.getByRole("button", { name: "Set order to SERVED" }),
    ).toBeVisible();

    await waiterCard
      .getByRole("button", { name: "Set order to SERVED" })
      .click();

    // --- SERVED leaves both boards ---------------------------------------
    // SERVED orders render in no column, so the order disappears from
    // /my-orders (waiter's own statusChanged push) and from /kitchen
    // (order:updated push) — no reloads on either page.
    await expect(
      waiterPage.getByText(String(tableNumber), { exact: true }),
    ).toHaveCount(0);
    await expect(
      kitchenPage.getByText(String(tableNumber), { exact: true }),
    ).toHaveCount(0);
    expect(waiterPage.url()).toMatch(/\/en\/my-orders/);
    expect(kitchenPage.url()).toMatch(/\/en\/kitchen/);

    await cleanup();
  });
});