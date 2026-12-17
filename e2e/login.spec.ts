import { test, expect } from "@playwright/test";
import { login, USERS } from "./helpers";

test.describe("role-based redirects", () => {
  // Server actions + cold compile can exceed the default 5s in dev.
  test.describe.configure({ timeout: 30_000 });

  test("login leads ADMIN to /staff", async ({ page }) => {
    await login(page, USERS.admin.email, USERS.admin.password);
    await expect(page).toHaveURL(/\/en\/staff\/?$/);
  });

  test("login leads WAITER to /menu", async ({ page }) => {
    await login(page, USERS.waiter.email, USERS.waiter.password);
    await expect(page).toHaveURL(/\/en\/menu\/?$/);
  });

  test("login leads KITCHEN to /kitchen", async ({ page }) => {
    await login(page, USERS.kitchen.email, USERS.kitchen.password);
    await expect(page).toHaveURL(/\/en\/kitchen\/?$/);
  });
});

test("login page loads for the default locale", async ({ page }) => {
  await page.goto("/en/login");
  await expect(page).toHaveTitle(/Login/);
});

test("protected routes redirect to login", async ({ page }) => {
  await page.goto("/en/menu");
  await expect(page).toHaveURL(/login/);
});