import { cardRoute } from "@/lib/card-route";

export const maxDuration = 300;

export const GET = (req: Request) => cardRoute(req, "quality", { etag: true });
