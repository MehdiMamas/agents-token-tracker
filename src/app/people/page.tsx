import { Frame } from "@/components/shell/frame";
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
    <>
      <Frame back />
      <main className="frame max-w-4xl space-y-5 py-8">
        <h1 className="page-heading">People</h1>
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          Manage who can open this dashboard or upload usage. People with &quot;Own data only&quot; see their own rows.
          Other names, computers and accounts stay hidden. Each new key appears once. The dashboard stores its hash.
        </p>
        <PeopleManager me={person.id} />
      </main>
    </>
  );
}
