import { NextRequest, NextResponse } from 'next/server';
import { ZodSchema, ZodError, z } from 'zod';

export interface SafeRouteContext {
  params?: Record<string, string>;
}

type SafeRouteBuilder<TInput, TOutput> = {
  input: <S extends ZodSchema>(schema: S) => SafeRouteBuilder<z.infer<S>, TOutput>;
  output: <S extends ZodSchema>(schema: S) => SafeRouteBuilder<TInput, z.infer<S>>;
  middleware: (fn: (req: NextRequest) => Promise<void>) => SafeRouteBuilder<TInput, TOutput>;
  handler: (
    fn: (ctx: { input: TInput; req: NextRequest; params: Record<string, string> }) => Promise<TOutput>
  ) => SafeRouteHandler;
};

export type SafeRouteHandler = (
  req: NextRequest,
  ctx?: SafeRouteContext
) => Promise<NextResponse>;

/**
 * Next.js App Router Route Handler를 타입 안전하게 만드는 빌더.
 *
 * @example
 * // app/api/users/route.ts
 * export const POST = createSafeRoute()
 *   .input(CreateUserSchema)
 *   .output(UserSchema)
 *   .handler(async ({ input }) => {
 *     return db.createUser(input);
 *   });
 */
export function createSafeRoute(): SafeRouteBuilder<unknown, unknown> {
  let inputSchema: ZodSchema | null = null;
  let outputSchema: ZodSchema | null = null;
  const middlewares: ((req: NextRequest) => Promise<void>)[] = [];

  const builder: SafeRouteBuilder<unknown, unknown> = {
    input(schema) {
      inputSchema = schema;
      return builder as SafeRouteBuilder<z.infer<typeof schema>, unknown>;
    },
    output(schema) {
      outputSchema = schema;
      return builder as SafeRouteBuilder<unknown, z.infer<typeof schema>>;
    },
    middleware(fn) {
      middlewares.push(fn);
      return builder;
    },
    handler(fn) {
      return async (req: NextRequest, ctx?: SafeRouteContext): Promise<NextResponse> => {
        try {
          // 미들웨어 실행
          for (const mw of middlewares) {
            await mw(req);
          }

          // 입력 파싱
          let input: unknown = undefined;
          if (inputSchema) {
            let raw: unknown;
            const contentType = req.headers.get('content-type') ?? '';
            if (contentType.includes('application/json')) {
              raw = await req.json();
            } else {
              const url = new URL(req.url);
              raw = Object.fromEntries(url.searchParams.entries());
            }
            const result = inputSchema.safeParse(raw);
            if (!result.success) {
              return NextResponse.json(
                { error: 'Validation failed', details: result.error.flatten() },
                { status: 400 }
              );
            }
            input = result.data;
          }

          // 핸들러 실행
          const output = await fn({
            input: input as never,
            req,
            params: (ctx?.params ?? {}) as Record<string, string>,
          });

          // 출력 검증
          if (outputSchema) {
            const result = outputSchema.safeParse(output);
            if (!result.success) {
              console.error('[next-safe-route] 응답 스키마 불일치:', result.error.flatten());
            }
          }

          return NextResponse.json(output);
        } catch (err) {
          if (err instanceof ZodError) {
            return NextResponse.json({ error: err.flatten() }, { status: 400 });
          }
          console.error('[next-safe-route] 핸들러 에러:', err);
          return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
        }
      };
    },
  };

  return builder;
}

/** 미들웨어가 공유되는 라우트 클라이언트 생성 */
export function createSafeRouteClient(clientMiddleware?: (req: NextRequest) => Promise<void>) {
  return {
    route: () => {
      const base = createSafeRoute();
      if (clientMiddleware) base.middleware(clientMiddleware);
      return base;
    },
  };
}
