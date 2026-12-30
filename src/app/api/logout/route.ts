import { COOKIE } from "@/lib/auth";
import { seeOther } from "@/lib/route";

export function POST() {
  const res = seeOther("/login");
  res.cookies.delete(COOKIE);
  return res;
}
