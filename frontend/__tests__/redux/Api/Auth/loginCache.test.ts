import { configureStore } from '@reduxjs/toolkit';
import { authApi } from '../../../../src/redux/Api/Auth';
import { configApi } from '../../../../src/redux/Api/Config';

// Keep both production API slices and their cache middleware. Stub only HTTP.
const mockRequest = jest.fn();
jest.mock('@reduxjs/toolkit/query/react', () => ({
    ...jest.requireActual('@reduxjs/toolkit/query/react'),
    fetchBaseQuery: () => (request: unknown) => mockRequest(request),
}));

const makeStore = () => configureStore({
    reducer: {
        [authApi.reducerPath]: authApi.reducer,
        [configApi.reducerPath]: configApi.reducer,
    },
    middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware().concat(authApi.middleware, configApi.middleware),
});

describe('transaction types across login sessions', () => {
    const original = [{ transaction_type: 'pacs.008' }];
    const updated = [...original, { transaction_type: 'pacs.002' }];
    let store: ReturnType<typeof makeStore>;

    beforeEach(() => {
        store = makeStore();
        mockRequest.mockReset();
    });

    afterEach(() => {
        store.dispatch(configApi.util.resetApiState());
        store.dispatch(authApi.util.resetApiState());
    });

    const getTypes = () => store.dispatch(configApi.endpoints.getTypes.initiate({}, { subscribe: false })).unwrap();

    it('fetches updated options after a successful login in the same store', async () => {
        mockRequest
            .mockResolvedValueOnce({ data: original })
            .mockResolvedValueOnce({ data: { token: 'new-session' } })
            .mockResolvedValueOnce({ data: updated });

        expect(await getTypes()).toEqual(original);
        expect(await getTypes()).toEqual(original);
        expect(mockRequest).toHaveBeenCalledTimes(1);

        await store.dispatch(authApi.endpoints.login.initiate({})).unwrap();

        expect(await getTypes()).toEqual(updated);
        expect(mockRequest).toHaveBeenLastCalledWith({ url: 'transaction-types', method: 'GET' });
    });

    it('keeps the cache when login fails', async () => {
        mockRequest
            .mockResolvedValueOnce({ data: original })
            .mockResolvedValueOnce({ error: { status: 401, data: 'Unauthorized' } });

        expect(await getTypes()).toEqual(original);
        await expect(store.dispatch(authApi.endpoints.login.initiate({})).unwrap()).rejects.toMatchObject({ status: 401 });

        expect(await getTypes()).toEqual(original);
        expect(mockRequest).toHaveBeenCalledTimes(2);
    });
});
