'use client';

import { type ChangeEvent, useState } from 'react';
import { type RequestState, useRequest } from '../../shared/use-request';
import type { FieldErrors, FormResult } from './checks';

type KeysOf<Values, T> = { [K in keyof Values]: Values[K] extends T ? K : never }[keyof Values] & string;
type TextElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export interface FormState<Values> {
  values: Values;
  set: <K extends keyof Values>(name: K, value: Values[K]) => void;
  errors: FieldErrors;
  /** Why the form was not sent, if it was not. */
  problem: string | null;
  request: RequestState;
  /** Props of a text field or a select. */
  text: (name: KeysOf<Values, string>) => { value: string; onChange: (event: ChangeEvent<TextElement>) => void; error: string | undefined };
  /** Props of a checkbox. */
  flag: (name: KeysOf<Values, boolean>) => { checked: boolean; onChange: (event: ChangeEvent<HTMLInputElement>) => void };
  /** Sends the body that `read` makes of the values, or shows what is wrong with them. */
  submit: <Body>(read: (values: Values) => FormResult<Body>, send: (body: Body) => Promise<void>) => Promise<void>;
}

export function useForm<Values extends object>(initial: Values): FormState<Values> {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const request = useRequest();

  const set = <K extends keyof Values>(name: K, value: Values[K]) => setValues((current) => ({ ...current, [name]: value }));

  return {
    values, set, errors, problem, request,
    text: (name) => ({
      value: values[name] as string,
      onChange: (event) => set(name, event.target.value as Values[typeof name]),
      error: errors[name],
    }),
    flag: (name) => ({
      checked: values[name] as boolean,
      onChange: (event) => set(name, event.target.checked as Values[typeof name]),
    }),
    async submit(read, send) {
      const result = read(values);
      setErrors(result.ok ? {} : result.errors);
      setProblem(result.ok ? null : result.message);
      if (result.ok) await request.run(() => send(result.body));
      else request.clear();
    },
  };
}
