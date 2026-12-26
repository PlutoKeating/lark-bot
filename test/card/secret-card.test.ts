import { expect, it } from 'vitest';
import { renderSecretCard } from '../../src/card/secret-card.js';

it('asks for the App Secret in a password field', () => {
  const card = JSON.stringify(renderSecretCard({ id: 'secret-1', scope: 'chat', ownerId: 'ou_owner', createdAt: 1 }));
  expect(card).toContain('"input_type":"password"');
  expect(card).toContain('"cmd":"secret-submit"');
});
