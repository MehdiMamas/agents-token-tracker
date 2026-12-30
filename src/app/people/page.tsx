import Link from "next/link";
import { redirect } from "next/navigation";
import { isLocal } from "@/lib/local";
import { pagePerson } from "@/lib/page-person";
import { PeopleManager } from "./people-manager";

export const dynamic = "force-dynamic";

export default async function People() {
  const person = await pagePerson();
  if (!person) redirect("/login");
  if (person.role !== "admin" || isLocal()) redirect("/");
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-6">
      <p><Link className="text-sm underline" href="/">← Dashboard</Link></p>
      <h1 className="text-2xl font-semibold tracking-tight">People</h1>
      <p className="text-sm text-muted-foreground">
        Everyone who can open this dashboard or upload usage. &quot;Own data only&quot; people see just their rows, nobody else&apos;s names, PCs or accounts. A new key is shown once; only its hash is stored.
      </p>
      <PeopleManager me={person.id} />
    </main>
  );
}
