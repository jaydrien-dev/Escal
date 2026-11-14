import { expect, test } from 'vitest';
import { richText } from '../web/rich.ts';

const r = (s: string) => richText(s, '/chat/t/1/send', 'Send');

test('tables, lists, bold and flow diagrams are drawn, and any HTML in a message is escaped', () => {
  const h = r('Here **is** it\n| Item | Price |\n|---|---|\n| A | 5 |\n- one\n- two\n```flow\nReceived -> Quoted -> <b>x</b>\n```\n<script>alert(1)</script>');
  expect(h).toContain('<strong>is</strong>');
  expect(h).toContain('<th scope="col">Item</th>');
  expect(h).toContain('<td>5</td>');
  expect(h).toContain('<li>two</li>');
  expect(h).toContain('class="rnode">Received');
  expect(h).not.toContain('<script>');
  expect(h).not.toContain('<b>x</b>');
});

test('choices become buttons that send the option as text; multi gives ticks; one option stays plain text', () => {
  const one = r('```choices\nWhich way?\n- By air\n- By "sea"\n```');
  expect(one).toContain('name="text" value="By air"');
  expect(one).toContain('value="By &quot;sea&quot;"');
  const many = r('```choices multi\nWhich?\n- A\n- B\n```');
  expect(many).toContain('type="checkbox" name="pick" value="A"');
  expect(r('```choices\nOnly\n- one\n```')).not.toContain('<button');
});

test('a link in a message may only point inside this site', () => {
  expect(r('[Open it](/quote/abc-123)')).toContain('<a href="/quote/abc-123">Open it</a>');
  expect(r('[x](//evil.example/a)')).not.toContain('<a ');
  expect(r('[x](https://evil.example)')).not.toContain('<a ');
  expect(r('[x](javascript:alert(1))')).not.toContain('<a ');
});
