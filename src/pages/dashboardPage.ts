import type { Locator } from '@playwright/test';
import { BasePage } from './basePage';

/** Theme values offered by the dashboard theme selector. */
export type DashboardTheme = 'light' | 'dark';

/**
 * Page Object for the authenticated dashboard (`/dashboard`).
 */
export class DashboardPage extends BasePage {
  protected readonly path = '/dashboard';

  /** "Welcome, <name>" heading. */
  get welcomeHeading(): Locator {
    return this.byTestId('welcome-heading');
  }

  /** New-task text input. */
  get newTaskInput(): Locator {
    return this.byTestId('new-task-input');
  }

  /** "Add task" button. */
  get addTaskButton(): Locator {
    return this.byTestId('add-task-button');
  }

  /** "N tasks remaining" counter. */
  get taskCounter(): Locator {
    return this.byTestId('task-count');
  }

  /** All task rows. */
  get taskItems(): Locator {
    return this.byTestId('task-item');
  }

  /** Title text of every task row (excludes the checkbox). */
  get taskTitles(): Locator {
    return this.byTestId('task-title');
  }

  /** Theme `<select>`. */
  get themeSelect(): Locator {
    return this.byTestId('theme-select');
  }

  /** "Sign out" button. */
  get logoutButton(): Locator {
    return this.byTestId('logout-button');
  }

  protected readyMarker(): Locator {
    return this.welcomeHeading;
  }

  /** Returns the welcome heading text, e.g. `"Welcome, QA User"`. */
  async getWelcomeText(): Promise<string> {
    return this.ui.getText(this.welcomeHeading);
  }

  /**
   * Adds a task through the input + button.
   *
   * @param title - Task title to add.
   */
  async addTask(title: string): Promise<void> {
    await this.ui.fill(this.newTaskInput, title, { description: `Type task "${title}"` });
    await this.ui.click(this.addTaskButton, { description: 'Click "Add task"' });
  }

  /**
   * Marks the task with the given title as completed.
   *
   * @param title - Exact title of an existing task.
   */
  async completeTask(title: string): Promise<void> {
    const row = this.taskItems.filter({ hasText: title });
    await this.ui.check(row.getByRole('checkbox'), {
      description: `Complete task "${title}"`,
    });
  }

  /** Returns the visible titles of all tasks, in order. */
  async getTaskTitles(): Promise<string[]> {
    const count = await this.taskTitles.count();
    const titles: string[] = [];
    for (let index = 0; index < count; index += 1) {
      titles.push(await this.ui.getText(this.taskTitles.nth(index)));
    }
    return titles;
  }

  /** Returns the "N tasks remaining" counter text. */
  async getTaskCounterText(): Promise<string> {
    return this.ui.getText(this.taskCounter);
  }

  /**
   * Picks a theme from the selector.
   *
   * @param theme - Theme value to select.
   */
  async selectTheme(theme: DashboardTheme): Promise<void> {
    await this.ui.selectOption(this.themeSelect, theme, {
      description: `Select theme "${theme}"`,
    });
  }

  /** Signs out and returns to the login page. */
  async logout(): Promise<void> {
    await this.ui.click(this.logoutButton, { description: 'Sign out' });
  }
}
