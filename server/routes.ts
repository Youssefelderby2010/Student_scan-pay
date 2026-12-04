import {Router, type Request as ExpressRequest, type Response as ExpressResponse} from 'express';
import {onRequest} from '../functions/api/[[route]].ts';
import {createSqliteD1Adapter} from './d1Adapter.ts';
import {db} from './db.ts';

function buildWebRequest(req: ExpressRequest): Request {
  const protocol = req.protocol || 'http';
  const host = req.get('host') || 'localhost:3000';
  const fullUrl = new URL(req.originalUrl, `${protocol}://${host}`).toString();

  const headers = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const v of val) headers.append(key, v);
    } else {
      headers.set(key, val);
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  let body: string | undefined;
  if (hasBody && req.body !== undefined) {
    if (typeof req.body === 'string') {
      body = req.body;
    } else {
      body = JSON.stringify(req.body);
      headers.set('content-type', 'application/json; charset=utf-8');
    }
    headers.delete('content-length');
  }

  return new Request(fullUrl, {
    method,
    headers,
    body,
  });
}

export function createApiRouter(): Router {
  const router = Router();
  const d1 = createSqliteD1Adapter(db);

  router.use(async (req: ExpressRequest, res: ExpressResponse) => {
    try {
      const webReq = buildWebRequest(req);
      const cfResponse = await onRequest({
        request: webReq,
        env: {
          DB: d1,
          ADMIN_INITIAL_PASSWORD: process.env.ADMIN_INITIAL_PASSWORD,
          ADMIN_RECOVERY_KEY: process.env.ADMIN_RECOVERY_KEY,
        },
      });

      res.status(cfResponse.status);
      cfResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      const responseBuffer = Buffer.from(await cfResponse.arrayBuffer());
      res.send(responseBuffer);
    } catch (err) {
      console.error('Local API bridge error:', err);
      res.status(500).json({error: 'حدث خطأ داخلي في الخادم.'});
    }
  });

  return router;
}
