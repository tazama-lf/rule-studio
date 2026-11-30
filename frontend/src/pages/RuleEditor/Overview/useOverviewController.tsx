import { yupResolver } from '@hookform/resolvers/yup';
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import type { DropdownOption } from "../../../components/DropDown";
import { useModal } from "../../../contexts/ModalContext";
import { useTab } from "../../../contexts/TabContext/useTab";
import { useGetTypesQuery, useLazyGetTxtpVersionsQuery } from "../../../redux/Api/Config";
import { useLazyGetGlobalVariablesQuery, useLazyGetNodesQuery, useSaveFlowMutation } from "../../../redux/Api/Rule-builder";
import { useCloneRuleMutation, useCreateRuleMutation } from "../../../redux/Api/Rules";
import { LocalStorage } from "../../../utils/Common/enums";
import { toDropdown } from "../../../utils/Common/helpers";
import { extractData, insertData } from "../../../utils/Common/storage";
import { ruleTypes } from "../../../utils/Constants/data";
import { defaultRuleFlow, defaultTestFlow, type RuleGlobals } from "../../../utils/Flow/defaultFlows";
import { setApiNodes } from "../../../utils/Flow/nodeTemplateService";
import { createRuleSchema } from "../../../validation/schemas";
import RuleConfig from "../Modals/RuleConfig";
import ViewNetworkMap from "../Modals/ViewNetworkMap";

interface RuleFormValues {
    rule_name: string;
    description: string;
    txtp: { label: string, value: string } | null;
    txtpVersion: { label: string, value: string } | null;
    version: string;
    rule_config_id: { label: string, value: string } | null;
    rule_type: { label: string, value: string } | null;
}

export interface IOverviewProps {
    data?: Record<string, unknown> | undefined,
    mode: string | null,
}

const useOverviewController = (props: IOverviewProps) => {

    const data = useMemo(
        () => props.data ?? extractData('trs_rule', LocalStorage, true),
        [props.data]
    )

    const { enableNextTab, enableAllTabs } = useTab()
    const { mode } = props
    const [versions, setVersions] = useState<string[]>([])

    const { data: types, isLoading } = useGetTypesQuery({})
    const [submit, { isLoading: createLoading }] = useCreateRuleMutation()
    const [clone] = useCloneRuleMutation()
    const [getVersions] = useLazyGetTxtpVersionsQuery()
    const [getNodes] = useLazyGetNodesQuery()
    const [getGlobalVariables] = useLazyGetGlobalVariablesQuery()
    const [saveFlow] = useSaveFlowMutation()
    const [savingDefaultFlows, setSavingDefaultFlows] = useState(false)

    const { open } = useModal()
    const user = extractData('user') || {}

    const resolveTxtp = (val: unknown): string | null => {
        if (!val) return null;
        if (typeof val === 'string') return val;
        if (typeof val === 'object' && 'transaction_type' in (val as object)) return (val as { transaction_type: string }).transaction_type;
        return null;
    };

    const getTxtpVersions = useCallback((type: string | number) => {
        getVersions({ type }).unwrap()
            .then((res) => {
                if (res) {
                    setVersions(res)
                }
            })
            .catch(() => {
                toast.error('Failed to load transaction type versions')
            })
    }, [getVersions])

    const initial: RuleFormValues = {
        rule_name: (data?.ruleName as string) ?? '',
        description: (data?.description as string) ?? '',
        txtp: toDropdown(resolveTxtp(data?.txtp)) as { label: string, value: string } | null,
        txtpVersion: toDropdown(data?.txtp_version as string) as { label: string, value: string } | null,
        version: (data?.version as string) ?? '',
        rule_config_id: toDropdown(data?.rule_config_id as string) as { label: string, value: string } | null,
        rule_type: toDropdown(data?.rule_type as string) as { label: string, value: string } | null,
    };

    const shouldValidate = mode === "clone" || !mode

    const {
        handleSubmit,
        formState: { errors },
        control,
        setValue,
        getValues
    } = useForm<RuleFormValues>({
        defaultValues: initial,
        resolver: shouldValidate ? yupResolver(createRuleSchema) : undefined,
    })

    const saveDefaultFlows = async (ruleId: string, txtp?: string) => {
        const [ruleNodes, testNodes, globals] = await Promise.all([
            getNodes('rule_builder').unwrap(),
            getNodes('test_case_generation').unwrap(),
            getGlobalVariables(ruleId).unwrap(),
        ])
        setApiNodes(ruleNodes as unknown[])
        await saveFlow({ ruleId, flowData: defaultRuleFlow(txtp), category: 'rule_builder' }).unwrap()
        setApiNodes(testNodes as unknown[])
        await saveFlow({ ruleId, flowData: defaultTestFlow(globals as RuleGlobals), category: 'test_case_generation' }).unwrap()
    }

    const onSubmit = async (values: RuleFormValues) => {
        const payload = {
            ruleName: values?.rule_name,
            description: values?.description,
            version: values?.version,
            txtp: values?.txtp?.value,
            rule_config_id: values?.rule_config_id?.value,
            rule_type: values?.rule_type?.value,
            txtpVersion: values?.txtpVersion?.value,
        }

        try {
            if (mode === 'clone' && !data?.id) {
                toast.error('Source rule ID is missing. Cannot clone rule.');
                return;
            }

            const res =
                mode === 'clone'
                    ? await clone({ id: data?.id, body: payload }).unwrap()
                    : await submit(payload).unwrap()

            insertData(res, 'trs_rule', LocalStorage, true)

            let hasCode = mode === 'clone'
            if (!hasCode) {
                setSavingDefaultFlows(true)
                hasCode = await saveDefaultFlows(String(res.id), payload.txtp)
                    .then(() => true)
                    .catch(() => {
                        toast.error('The rule has no starter code yet; use Reset in the Rule builder and Test cases')
                        return false
                    })
                    .finally(() => setSavingDefaultFlows(false))
            }

            toast.success(
                mode === 'clone'
                    ? 'Rule Successfully Cloned'
                    : 'Rule Successfully Created'
            )

            // The GitHub repository is created later, on Sync On Github in the Simulation tab
            if (hasCode) enableAllTabs()
            enableNextTab()
        } catch (error: unknown) {
            const errorMessage =
                (error as { data?: { message?: string } })?.data?.message ||
                (mode === 'clone'
                    ? 'Failed to clone rule'
                    : 'Failed to create rule')
            toast.error(errorMessage)
        }
    }

    const handleNext = () => {
        enableNextTab()
    }

    const getRuleName = useCallback((id: string) => {
        if (!id) return ''
        const rule_no = id.toString().split('@')
        return `${rule_no?.[0]}`
    }, [user?.tenantId])

    const handleRuleValue = (val: DropdownOption) => {
        setValue('rule_config_id', val as { label: string, value: string })
        const name = getRuleName(val?.value as string)
        setValue('rule_name', name)
    }

    useEffect(() => {
        if (mode === 'clone' && data?.txtp_version) {
            getTxtpVersions(data?.txtp as string | number)
        }
    }, [mode, data?.txtp_version, data?.txtp, getTxtpVersions])

    useEffect(() => {
        if (data) {
            setValue('rule_config_id', toDropdown(data?.rule_config_id as string) as { label: string, value: string } | null)
            setValue('rule_type', toDropdown(data?.rule_type as string) as { label: string, value: string } | null)
            setValue('txtp', toDropdown(resolveTxtp(data?.txtp)) as { label: string, value: string } | null)
            setValue('txtpVersion', toDropdown(data?.txtp_version as string) as { label: string, value: string } | null)
            setValue('version', (data?.version as string) ?? '')
            setValue('description', (data?.description as string) ?? '')
            const name = getRuleName(data?.rule_config_id as string)
            setValue('rule_name', name)
        }
    }, [data, setValue, getRuleName])

    // Backfill trs_endpoint_path when loading an existing rule (edit/resume) and types are available
    useEffect(() => {
        const txtp = resolveTxtp(data?.txtp)
        if (!txtp || !types) {
            insertData(null, 'trs_endpoint_path', LocalStorage, true)
            return
        }
        const matched = (types as { transaction_type: string; endpoint_path: string }[] | undefined)
            ?.find(item => item.transaction_type === txtp)
        insertData(matched?.endpoint_path ?? null, 'trs_endpoint_path', LocalStorage, true)
    }, [data?.txtp, types])

    const handleTxTp = (val: DropdownOption) => {
        setValue('txtp', val as { label: string, value: string })
        setValue('txtpVersion', null)
        if (val?.value) {
            getTxtpVersions(val?.value)
            const matched = (types as { transaction_type: string; endpoint_path: string }[] | undefined)
                ?.find(item => item.transaction_type === val.value)
            insertData(matched?.endpoint_path ?? null, 'trs_endpoint_path', LocalStorage, true)
        } else {
            insertData(null, 'trs_endpoint_path', LocalStorage, true)
        }
    }

    const handleRuleConfig = () => {
        const currentRuleConfigId = getValues('rule_config_id')
        open(`${mode === 'view' ? 'View' : 'Select'} Rule Config`, <RuleConfig mode={mode} ruleConfigId={currentRuleConfigId?.value} handleRuleValue={handleRuleValue} />, null, { maxWidth: 'md' })
    }

    const handleNetworkMap = () => {
        open('View Network Map', <ViewNetworkMap />, null, { maxWidth: 'md' })
    }

    return {
        values: {
            control,
            isEdit: mode === 'edit' || mode === 'view' || (data && !mode),
            errors,
            isLoading,
            rule_config_id: getValues('rule_config_id'),
            createLoading: createLoading || savingDefaultFlows,
            transactions: (types as { transaction_type: string; endpoint_path: string }[] | undefined)
                ?.reduce((acc: { label: string; value: string }[], item) => {
                    if (!acc.some(t => t.value === item.transaction_type)) {
                        acc.push({ label: item.transaction_type, value: item.transaction_type });
                    }
                    return acc;
                }, []) || [],
            txtpVersions: versions?.map((item: string) => ({ label: item, value: item })) || [],
            ruleTypes: ruleTypes.map(({ display, value }) => { return { label: display, value } }),
        },
        functions: {
            handleSubmit: handleSubmit(onSubmit),
            handleRuleConfig,
            handleNetworkMap,
            handleTxTp,
            handleNext
        }
    }
}

export default useOverviewController;
