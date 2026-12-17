jest.mock('@/external/deriv-core', () => ({
    buildAuthorizationUrl: jest.fn(),
    buildSignUpUrl: jest.fn(),
    getAuthInfo: jest.fn(),
    parseReferralLink: jest.fn(() => null),
    parseLandingParams: jest.fn(() => null),
    resolveReferralViaProxy: jest.fn(async () => null),
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        getAuthenticatedWebSocketURL: jest.fn(),
    },
}));

import { getAuthInfo } from '@/external/deriv-core';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { getSocketURL, WS_SERVERS } from '../config';

describe('getSocketURL authenticated session handling', () => {
    const originalEnvironment = process.env.NEXT_PUBLIC_DERIV_ENV;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.NEXT_PUBLIC_DERIV_ENV = 'production';
    });

    afterAll(() => {
        process.env.NEXT_PUBLIC_DERIV_ENV = originalEnvironment;
    });

    it('uses the public endpoint only when no OAuth access token exists', async () => {
        (getAuthInfo as jest.Mock).mockReturnValue(null);

        await expect(getSocketURL()).resolves.toBe(WS_SERVERS.PRODUCTION);
        expect(DerivWSAccountsService.getAuthenticatedWebSocketURL).not.toHaveBeenCalled();
    });

    it('uses the authenticated OTP WebSocket URL when OAuth is available', async () => {
        (getAuthInfo as jest.Mock).mockReturnValue({ access_token: 'test-access-token' });
        (DerivWSAccountsService.getAuthenticatedWebSocketURL as jest.Mock).mockResolvedValue(
            'wss://authenticated.example.test/session'
        );

        await expect(getSocketURL()).resolves.toBe('wss://authenticated.example.test/session');
        expect(DerivWSAccountsService.getAuthenticatedWebSocketURL).toHaveBeenCalledWith('test-access-token');
    });

    it('does not silently downgrade to the public socket when authenticated OTP fails', async () => {
        const otpError = new Error('Failed to fetch OTP: 403 Forbidden');
        (getAuthInfo as jest.Mock).mockReturnValue({ access_token: 'test-access-token' });
        (DerivWSAccountsService.getAuthenticatedWebSocketURL as jest.Mock).mockRejectedValue(otpError);

        await expect(getSocketURL()).rejects.toBe(otpError);
    });
});
