import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockRefetch = jest.fn();
let mockQuery: Record<string, unknown>;
jest.mock('../../../../../src/redux/Api/RulePipeline', () => ({
    useGetRuleBuildReportQuery: () => ({ refetch: mockRefetch, ...mockQuery }),
}));

import PipelineReport from '../../../../../src/pages/RuleEditor/Simulation/RulePipeline/PipelineReport';

describe('PipelineReport', () => {
    beforeEach(() => jest.clearAllMocks());

    it('shows the report of the build', () => {
        mockQuery = { data: '<html>report</html>', isLoading: false, isError: false };
        render(<PipelineReport buildId="7" />);

        expect(screen.getByTitle('Unit test report')).toHaveAttribute('srcdoc', '<html>report</html>');
        expect(screen.getByTitle('Unit test report')).toHaveAttribute('sandbox', '');
    });

    it('says when the report cannot be loaded and loads it again on request', async () => {
        mockQuery = { data: undefined, isLoading: false, isError: true, isFetching: false };
        render(<PipelineReport buildId="7" />);

        expect(screen.queryByTitle('Unit test report')).not.toBeInTheDocument();
        expect(screen.getByText('The test report could not be loaded.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(mockRefetch).toHaveBeenCalled();
    });
});
