import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { configApi } from "../Config";

const BASE_URL = import.meta.env.VITE_API_URL as string;

export const authApi = createApi({
    reducerPath: 'authApi',
    baseQuery: fetchBaseQuery({ baseUrl: `${BASE_URL}/auth/` }),
    endpoints: (builder) => ({
        login: builder.mutation({
            query: (body) => ({
                url: `login`,
                method: "POST",
                body: { ...body }
            }),
            async onQueryStarted(_, { dispatch, queryFulfilled }) {
                try {
                    await queryFulfilled;
                } catch {
                    return;
                }
                // Config queries share cache keys across sessions, even when the tenant changes.
                dispatch(configApi.util.resetApiState());
            },
        }),
    }),
})

export const {
    useLoginMutation,
} = authApi
