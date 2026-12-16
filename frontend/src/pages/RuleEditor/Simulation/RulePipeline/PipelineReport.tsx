import { Alert, Box, Button } from '@mui/material';
import Loader from '../../../../components/Loader';
import { useGetRuleBuildReportQuery } from '../../../../redux/Api/RulePipeline';

const PipelineReport = ({ buildId }: { buildId: string }) => {
    const { data, isLoading, isError, isFetching, refetch } = useGetRuleBuildReportQuery(buildId)

    if (isLoading) {
        return <Loader center />
    }

    if (isError && !data) {
        return (
            <Alert
                severity="error"
                action={<Button color="inherit" size="small" disabled={isFetching} onClick={() => { void refetch() }}>Retry</Button>}
            >
                The test report could not be loaded.
            </Alert>
        )
    }

    return (
        <Box
            component="iframe"
            title="Unit test report"
            sandbox=""
            srcDoc={data}
            sx={{ width: '100%', height: '70vh', border: '1px solid #e0e0e0', borderRadius: 1 }}
        />
    )
}

export default PipelineReport
