import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

// A separate client of the same legacy sync protocol used by the mobile app,
// with its own OIDC session. No dashboard state, token or storage is shared.
export async function connectSyncPeer({ issuer, socketUrl, username, password }) {
  const tokenResponse = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: 'balance-sync-peer-e2e',
      grant_type: 'password',
      username,
      password,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(tokenResponse.status, 200, 'The separate fixture client can sign in');
  const { access_token: accessToken } = await tokenResponse.json();
  assert.equal(typeof accessToken, 'string');

  const socket = new WebSocket(socketUrl, ['balance', `balance.bearer.${accessToken}`]);
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(15_000) });
    assert.equal(socket.protocol, 'balance');
  } catch (error) {
    socket.close();
    throw error;
  }

  async function request(operation) {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(`Timed out waiting for ${operation.event} on ${operation.collection}`), 15_000);
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeEventListener('message', receive);
        socket.removeEventListener('close', closed);
      };
      const fail = (message) => {
        cleanup();
        reject(new Error(message));
      };
      const closed = () => fail(`Fixture sync peer closed while waiting for ${operation.event}`);
      const receive = ({ data }) => {
        let response;
        try { response = JSON.parse(data); } catch { fail('Fixture sync peer received invalid JSON'); return; }
        if (response.requestId !== requestId) return;
        if (response.event !== `${operation.event}_response` || response.collection !== operation.collection) {
          fail(`Unexpected fixture sync response for ${operation.collection}: ${response.event} (${response.code ?? 'no code'})`);
          return;
        }
        cleanup();
        resolve(response);
      };
      socket.addEventListener('message', receive);
      socket.addEventListener('close', closed);
      try {
        socket.send(JSON.stringify({ ...operation, requestId }));
      } catch (error) {
        fail(error.message);
      }
    });
  }

  return {
    async pull(collection) {
      const documents = [];
      let checkpoint = null;
      for (let page = 0; page < 10; page += 1) {
        const response = await request({ event: 'pull', collection, checkpoint, limit: 200 });
        documents.push(...response.documents);
        if (!response.hasMoreDocuments) return documents;
        assert.ok(response.checkpoint, 'A paginated response provides the next checkpoint');
        checkpoint = response.checkpoint;
      }
      throw new Error(`Unexpected volume of fixture documents in ${collection}`);
    },
    async push(collection, ...documents) {
      const { conflicts, rejections } = await request({
        event: 'push',
        collection,
        rows: documents.map((newDocumentState) => ({ newDocumentState })),
      });
      assert.deepEqual(conflicts, [], `Fixture ${collection} writes have no conflicts`);
      assert.deepEqual(rejections ?? [], [], `Fixture ${collection} writes are accepted`);
    },
    close: () => socket.close(),
  };
}
