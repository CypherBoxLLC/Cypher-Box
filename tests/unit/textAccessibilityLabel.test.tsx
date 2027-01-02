/**
 * The label the shared Text component gives a screen reader (and its test id) is the text it shows, nested spans
 * included. It used to be written with children.toString(), which put "[object Object]" where a styled span sits
 * inside a sentence and a comma between every two pieces. Plain strings and numbers read as before.
 */

import React from 'react';
import renderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { Text as RNText } from 'react-native';

import Text from '../../src/component-library/Text';
import loc from '../../loc';

const render = (node: React.ReactElement): ReactTestRenderer => {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(node);
  });
  return tree as ReactTestRenderer;
};

// the outer text's label and test id, which are always the same string
const labelOf = (node: React.ReactElement): string => {
  const outer = render(node).root.findAllByType(RNText)[0];
  expect(outer.props.testID).toBe(outer.props.accessibilityLabel);
  return outer.props.accessibilityLabel;
};

describe('Text accessibility label', () => {
  it('reads a plain string as before', () => {
    expect(labelOf(<Text>Reveal</Text>)).toBe('textReveal');
  });

  it('reads a number as before', () => {
    expect(labelOf(<Text>{12}</Text>)).toBe('text12');
  });

  it('reads a styled span inside a sentence as its text', () => {
    const sentence = loc.formatString(loc.cypherbox.account.ark_seed.header_note, {
      backup_file: <Text style={{ color: '#FF5A5A' }}>{loc.cypherbox.account.ark_seed.bark_backup_file}</Text>,
    });
    const label = labelOf(<Text>{sentence}</Text>);

    expect(label).not.toContain('[object Object]');
    expect(label).toBe(
      `text${loc.cypherbox.account.ark_seed.header_note.replace('{backup_file}', loc.cypherbox.account.ark_seed.bark_backup_file)}`,
    );
  });

  it('reads a span that is the only child', () => {
    expect(
      labelOf(
        <Text>
          <Text bold>On</Text>
        </Text>,
      ),
    ).toBe('textOn');
  });

  it('joins several pieces without commas, and skips the empty ones', () => {
    const done = false;
    expect(
      labelOf(
        <Text>
          {'Save backup file'}
          {done ? '  ✓' : ''}
          {null}
          {done && 'never'}
        </Text>,
      ),
    ).toBe('textSave backup file');
    expect(
      labelOf(
        <Text>
          {'Save backup file'}
          {'  ✓'}
        </Text>,
      ),
    ).toBe('textSave backup file  ✓');
  });

  it('keeps the warning sign in the label on iOS, where it is drawn in a span of its own', () => {
    expect(labelOf(<Text>⚠ On this phone only</Text>)).toBe('text⚠ On this phone only');
  });
});
