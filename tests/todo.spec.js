// Пример автотестов для https://demo.playwright.dev/todomvc
// Теги в названии: @smoke / @regression — набор, @TC-<id> — связь с тест-кейсом в QA Hub
const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  await page.goto('./');
});

test('Главная страница открывается @smoke @TC-1', async ({ page }) => {
  await expect(page).toHaveTitle(/TodoMVC/);
  await expect(page.getByPlaceholder('What needs to be done?')).toBeVisible();
});

test('Добавление задачи @smoke @regression @TC-2', async ({ page }) => {
  const input = page.getByPlaceholder('What needs to be done?');
  await input.fill('Купить молоко');
  await input.press('Enter');
  await expect(page.getByTestId('todo-title')).toHaveText(['Купить молоко']);
});

test('Отметка задачи выполненной @regression @TC-3', async ({ page }) => {
  const input = page.getByPlaceholder('What needs to be done?');
  await input.fill('Написать тест-кейсы');
  await input.press('Enter');
  await page.getByTestId('todo-item').getByRole('checkbox').check();
  await expect(page.getByTestId('todo-item')).toHaveClass(/completed/);
});

test('Удаление задачи @regression @TC-4', async ({ page }) => {
  const input = page.getByPlaceholder('What needs to be done?');
  await input.fill('Временная задача');
  await input.press('Enter');
  const item = page.getByTestId('todo-item');
  await item.hover();
  await item.getByRole('button', { name: 'Delete' }).click();
  await expect(item).toHaveCount(0);
});

test('Фильтр «Active» @regression @TC-5', async ({ page }) => {
  const input = page.getByPlaceholder('What needs to be done?');
  for (const t of ['Первая', 'Вторая']) {
    await input.fill(t);
    await input.press('Enter');
  }
  await page.getByTestId('todo-item').first().getByRole('checkbox').check();
  await page.getByRole('link', { name: 'Active' }).click();
  await expect(page.getByTestId('todo-title')).toHaveText(['Вторая']);
});
