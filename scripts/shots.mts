import { bySel, click, completeSession, fixtureText, moveAway, newSessionButton, sendMessage, sessionRow, type Pilot } from '@miorin/dsh-plugin-shots'

const list = bySel('[data-sidebar-list-area] [role="tree"]')

export default {
  locales: ['zh', 'en'],
  // Leave time to switch away, so the reply finishes while another session is open.
  model: { replyDelayMs: 4000 },
  scenes: [{
    id: 'main',
    async capture(page, { locale, pick }) {
      const text = fixtureText(locale)
      const row = sessionRow(text.title)
      const blank = sessionRow(text.newSession)
      if (!await page.eval(`Boolean(${blank}) && Boolean(${row})`)) {
        // The first turn names the session. The second one finishes after the switch.
        await completeSession(page, undefined, locale)
        await sendMessage(page, pick('再检查一遍截图。', 'Check the screenshots once more.'), locale)
        await click(page, newSessionButton(locale))
        await page.waitFor(`(${blank})?.getAttribute('aria-selected') === 'true'`)
      }
      await moveAway(page)
      const witness = await page.waitFor(`(() => {
        const el = ${row}
        const status = el?.textContent.replace(${JSON.stringify(text.title)}, '')
        return el?.getAttribute('aria-selected') !== 'true' && status?.includes(${JSON.stringify(pick('未读', 'Unread'))}) && { title: ${JSON.stringify(text.title)}, unread: true }
      })()`, 30_000)
      return { finder: list, padding: 6, witness }
    },
  }],
} satisfies Pilot
