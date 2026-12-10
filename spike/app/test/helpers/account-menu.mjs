// The account actions live inside #accountMenu; tests that need Yönetim/Parola/Çıkış
// open the menu first instead of clicking a hidden top-bar button.
export async function openAccountMenu(page) {
  const menu = page.locator('#accountMenu');
  await menu.waitFor({ state: 'visible' });
  if (!(await menu.evaluate((element) => element.open))) {
    await page.locator('#accountMenu > summary').click();
  }
  await menu.locator('.account-panel').waitFor({ state: 'visible' });
  return menu;
}
