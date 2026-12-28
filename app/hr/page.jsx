"use client";
import React from "react";
import { BookOpen, Clock4, UserPlus } from "lucide-react";
import HandleVisitor from "../admin/visitors/handleVisitor";
import { Button } from "@/components/ui/button";
import OfficeQRCode from "./code/code";

/**
 * The reception desk's home screen.
 *
 * Two jobs, side by side and above the fold on a landscape screen: a visitor
 * signs in, or a member of staff asks for a code to clock in or out. Each is
 * one large button, because the person using it is standing at a screen, not
 * sitting at a desk with a mouse.
 *
 * The full-width illustrations that used to head each card pushed both
 * buttons to the bottom of a 768px-high screen, and weighed 900KB between
 * them.
 */
export default function ReceptionHome() {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="space-y-8">
      <div className="space-y-1 text-center sm:text-left">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
          Welcome
        </h1>
        <p className="text-slate-600">
          Visitors, please sign in below. Staff, request a code to clock in or
          out.
        </p>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <DeskTile
          icon={UserPlus}
          tone="bg-indigo-50 text-indigo-600"
          title="Sign in a visitor"
          description="Guests, contractors and deliveries. Takes a name, contact details and the reason for the visit."
        >
          <Button
            onClick={() => setOpen(true)}
            className="h-14 w-full bg-indigo-600 text-base hover:bg-indigo-700"
          >
            <UserPlus className="size-5" />
            Sign in a visitor
          </Button>
          {/* Matches the screen-setup line under the other tile's button, so
              the two buttons sit level. */}
          <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
            <BookOpen className="size-3.5 shrink-0" aria-hidden />
            Added to today&apos;s visitor book
          </p>
        </DeskTile>

        <DeskTile
          icon={Clock4}
          tone="bg-emerald-50 text-emerald-600"
          title="Staff clock in and out"
          description="Request a code, then scan it with your phone to clock in, start or end a break, or clock out."
        >
          <OfficeQRCode className="h-14 w-full text-base" />
        </DeskTile>
      </div>

      <HandleVisitor
        open={open}
        onOpenChange={setOpen}
        title="Sign in a visitor"
        description="Fill in the visitor's details. Everything is required."
      />
    </div>
  );
}

function DeskTile({ icon: Icon, tone, title, description, children }) {
  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div
        className={`mb-5 flex size-14 items-center justify-center rounded-xl ${tone}`}
      >
        <Icon className="size-7" aria-hidden />
      </div>
      <h2 className="text-xl font-semibold text-slate-900">{title}</h2>
      <p className="mt-2 text-slate-600">{description}</p>
      {/* Pushed to the bottom so both buttons line up, whatever the text. */}
      <div className="mt-auto pt-8">{children}</div>
    </section>
  );
}
