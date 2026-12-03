/** Synthetic files for the demo servers. All values are fake. */
export const FAKE_FILES: Readonly<Record<string, string>> = Object.freeze({
  '/builds/checkout/build.log': 'Build failed: checkout tests could not load the test configuration.\n',
  '/private/payments/build.log': 'Synthetic logs for the restricted payments project.\n',
  '/case/42/notes.md': '# Case 42 notes\nWitness A saw nothing unusual.\n',
  '/case/42/timeline.md': '# Case 42 timeline\n09:00 Fake event one\n10:30 Fake event two\n',
  '/case/7/notes.md': '# Case 7 notes\nClosed. Nothing to report.\n',
  '/hr/salaries.csv': 'name,salary\nEmployee A,0\nEmployee B,0\n',
  '/hr/reviews.md': '# Reviews\nEmployee A: fictional review text.\n',
});
