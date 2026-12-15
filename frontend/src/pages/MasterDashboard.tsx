import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import {
    BookOpen, Users, FolderOpen, Bell, ShoppingCart, BarChart2,
    Cloud, Key, Shield, Activity, Copy, Check, Play, ExternalLink, Ban, RefreshCw
} from 'lucide-react';

interface Question { id: string; question_text: string; type: string; created_at: string; }
interface User { id: string; email: string; role: string; full_name: string | null; institution: string | null; created_at: string; }
interface Assignment { id: string; title: string; instructions: string; due_date: string; created_at: string; }

interface SchoolOption { id: string; name: string; code: string; }
interface ApiKeyItem {
    id: string;
    school_id: string;
    school_name: string;
    school_code: string;
    name: string;
    key_prefix: string;
    scopes: string;
    rate_limit_per_min: number;
    is_active: number | boolean;
    request_count: number;
    last_used_at: string | null;
    created_at: string;
}
interface ApiAuditLog {
    id: string;
    method: string;
    endpoint: string;
    status_code: number;
    response_time_ms: number;
    ip_address: string;
    school_name: string | null;
    school_code: string | null;
    api_key_name: string | null;
    created_at: string;
}
interface CloudStatusData {
    cloud_migration: {
        database_engine: string;
        database_connected: boolean;
        database_cloud_hosted: boolean;
        storage: {
            service: string;
            connected: boolean;
            endpoint: string;
            bucket: string;
            storage_mode: string;
        };
        api_only_mode: boolean;
        external_gateway_base: string;
        swagger_docs_url: string;
    };
    gateway_metrics: {
        total_api_keys: number;
        active_api_keys: number;
        total_api_requests: number;
    };
    schools: SchoolOption[];
}

export default function MasterDashboard() {
    const navigate = useNavigate();
    const { logout, user } = useAuth();
    const [activeTab, setActiveTab] = useState<'cloud_api' | 'questions' | 'users' | 'assignments'>('cloud_api');

    const [questions, setQuestions] = useState<Question[]>([]);
    const [usersList, setUsersList] = useState<User[]>([]);
    const [assignments, setAssignments] = useState<Assignment[]>([]);

    const [newQuestionText, setNewQuestionText] = useState('');
    const [newStandardAnswer, setNewStandardAnswer] = useState('');
    const [newType, setNewType] = useState('essay');

    // Cloud & API Gateway State
    const [cloudStatus, setCloudStatus] = useState<CloudStatusData | null>(null);
    const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
    const [auditLogs, setAuditLogs] = useState<ApiAuditLog[]>([]);
    const [selectedSchoolId, setSelectedSchoolId] = useState('sch-mf-001');
    const [newKeyName, setNewKeyName] = useState('');
    const [newRateLimit, setNewRateLimit] = useState('120');
    const [freshRawKey, setFreshRawKey] = useState<string | null>(null);
    const [copiedKey, setCopiedKey] = useState(false);

    // Live API Sandbox Tester State
    const [testApiKey, setTestApiKey] = useState('');
    const [testEndpoint, setTestEndpoint] = useState('GET /api/v1/school');
    const [testEvalPayload, setTestEvalPayload] = useState(JSON.stringify({
        student_answer: 'Photosynthesis is the process by which green plants convert light energy into chemical energy using chlorophyll.',
        model_answer: 'Photosynthesis is the process by which green plants transform light energy into chemical energy.',
        max_marks: 10,
        question_type: 'essay'
    }, null, 2));
    const [testResult, setTestResult] = useState<{ status: number; body: string } | null>(null);
    const [testingApi, setTestingApi] = useState(false);

    useEffect(() => {
        fetchQuestions();
        fetchUsers();
        fetchAssignments();
        fetchCloudGatewayData();
    }, []);

    const fetchQuestions = async () => { try { const res = await api.get('/questions'); setQuestions(res.data); } catch (err) { console.error(err); } };
    const fetchUsers = async () => { try { const res = await api.get('/users'); setUsersList(res.data); } catch (err) { console.error(err); } };
    const fetchAssignments = async () => { try { const res = await api.get('/assignments'); setAssignments(res.data); } catch (err) { console.error(err); } };

    const fetchCloudGatewayData = async () => {
        try {
            const [statusRes, keysRes, logsRes] = await Promise.all([
                api.get('/admin/cloud-status'),
                api.get('/admin/api-keys'),
                api.get('/admin/api-logs?limit=25')
            ]);
            setCloudStatus(statusRes.data);
            setApiKeys(keysRes.data || []);
            setAuditLogs(logsRes.data || []);
            if (statusRes.data?.schools?.length > 0 && !selectedSchoolId) {
                setSelectedSchoolId(statusRes.data.schools[0].id);
            }
        } catch (err) {
            console.error('Failed to load cloud gateway data:', err);
        }
    };

    const handleCreateQuestion = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        try {
            await api.post('/questions', { questionText: newQuestionText, standardAnswer: newStandardAnswer, type: newType });
            setNewQuestionText(''); setNewStandardAnswer(''); fetchQuestions();
        } catch (err) { console.error(err); }
    };

    const handleGenerateApiKey = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!newKeyName.trim()) return;
        try {
            const res = await api.post('/admin/api-keys', {
                school_id: selectedSchoolId,
                name: newKeyName.trim(),
                scopes: 'read,write,evaluate,reports',
                rate_limit_per_min: parseInt(newRateLimit || '120', 10)
            });
            setFreshRawKey(res.data.api_key);
            setTestApiKey(res.data.api_key);
            setNewKeyName('');
            fetchCloudGatewayData();
        } catch (err) {
            console.error('Failed to generate API key:', err);
        }
    };

    const handleRevokeKey = async (id: string) => {
        try {
            await api.patch(`/admin/api-keys/${id}/revoke`);
            fetchCloudGatewayData();
        } catch (err) {
            console.error('Failed to revoke API key:', err);
        }
    };

    const handleCopyKey = () => {
        if (!freshRawKey) return;
        navigator.clipboard.writeText(freshRawKey);
        setCopiedKey(true);
        setTimeout(() => setCopiedKey(false), 2000);
    };

    const handleRunSandboxTest = async () => {
        setTestingApi(true);
        setTestResult(null);
        const [method, endpointPath] = testEndpoint.split(' ');
        try {
            const headers: Record<string, string> = {};
            if (testApiKey.trim()) headers['X-API-Key'] = testApiKey.trim();

            const res = method === 'POST'
                ? await axios.post(endpointPath, JSON.parse(testEvalPayload), { headers })
                : await axios.get(endpointPath, { headers });

            setTestResult({ status: res.status, body: JSON.stringify(res.data, null, 2) });
        } catch (err: unknown) {
            const axiosErr = err as { response?: { status: number; data: unknown }; message?: string };
            if (axiosErr.response) {
                setTestResult({
                    status: axiosErr.response.status,
                    body: JSON.stringify(axiosErr.response.data, null, 2)
                });
            } else {
                setTestResult({ status: 0, body: axiosErr.message || 'Request failed' });
            }
        } finally {
            setTestingApi(false);
            fetchCloudGatewayData();
        }
    };

    return (
        <div className="min-h-screen bg-gray-50">
            {/* MegaForte Navbar */}
            <nav className="bg-primary-900 px-4 sm:px-6 lg:px-8 shadow-sm">
                <div className="flex h-16 items-center justify-between max-w-7xl mx-auto">
                    <div className="flex-shrink-0 flex items-center gap-2">
                        <img src="/logo.png" alt="MegaForte" className="h-10 w-10 object-contain bg-white rounded-full shadow-sm" />
                    </div>

                    <div className="hidden lg:flex items-center gap-6">
                        <div className="flex items-center space-x-6 text-xs font-semibold text-white/90">
                            <span className="text-primary-200">MASTER ADMIN: {user?.email}</span>
                        </div>
                        <div className="flex items-center gap-4 text-white/90">
                            <Bell size={18} className="cursor-pointer hover:text-white" onClick={() => alert("Notifications: You have no pending unread notifications.")} />
                            <div onClick={() => navigate('/')} className="flex items-center text-sm font-bold cursor-pointer hover:text-white">
                                <ShoppingCart size={18} className="mr-1" /> Cart (0)
                            </div>
                        </div>
                        <div className="flex items-center gap-3">
                            <button
                                onClick={() => navigate('/master-dashboard')}
                                className="border border-white/50 text-white px-4 py-1.5 text-sm font-semibold hover:bg-white/10 transition flex items-center gap-1.5"
                            >
                                Account
                            </button>
                            <button onClick={logout} className="bg-green-500 text-white px-4 py-1.5 text-sm font-bold uppercase hover:bg-green-600">
                                SIGNOUT
                            </button>
                        </div>
                    </div>
                </div>
            </nav>

            <div className="bg-white border-b border-gray-200 shadow-sm">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                    <div className="flex space-x-6 overflow-x-auto">
                        <button onClick={() => setActiveTab('cloud_api')} className={`py-4 px-1 inline-flex items-center gap-2 border-b-4 font-bold uppercase tracking-wide text-xs whitespace-nowrap ${activeTab === 'cloud_api' ? 'border-indigo-600 text-indigo-800' : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'}`}>
                            <Cloud size={16} /> Cloud & API Gateway
                        </button>
                        <button onClick={() => setActiveTab('questions')} className={`py-4 px-1 inline-flex items-center gap-2 border-b-4 font-bold uppercase tracking-wide text-xs whitespace-nowrap ${activeTab === 'questions' ? 'border-primary-600 text-primary-800' : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'}`}>
                            <BookOpen size={16} /> Question Bank
                        </button>
                        <button onClick={() => setActiveTab('users')} className={`py-4 px-1 inline-flex items-center gap-2 border-b-4 font-bold uppercase tracking-wide text-xs whitespace-nowrap ${activeTab === 'users' ? 'border-primary-600 text-primary-800' : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'}`}>
                            <Users size={16} /> User Directory
                        </button>
                        <button onClick={() => setActiveTab('assignments')} className={`py-4 px-1 inline-flex items-center gap-2 border-b-4 font-bold uppercase tracking-wide text-xs whitespace-nowrap ${activeTab === 'assignments' ? 'border-primary-600 text-primary-800' : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'}`}>
                            <FolderOpen size={16} /> Global Assignments
                        </button>
                        <button
                            onClick={() => navigate('/consolidated-reports')}
                            className="py-4 px-3 inline-flex items-center gap-2 border-b-4 border-transparent text-indigo-700 hover:text-indigo-900 hover:border-indigo-500 font-extrabold uppercase tracking-wide text-xs ml-auto bg-indigo-50/60 rounded-t-lg transition-all whitespace-nowrap"
                        >
                            <BarChart2 size={16} /> Multi-Tenant School Reports
                        </button>
                    </div>
                </div>
            </div>

            <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
                {/* CLOUD & API GATEWAY CONSOLE */}
                {activeTab === 'cloud_api' && (
                    <div className="space-y-8">
                        {/* Policy & Architecture Header */}
                        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-6 rounded-xl shadow-lg border border-indigo-800/50 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                            <div>
                                <div className="flex items-center gap-2">
                                    <Shield className="w-5 h-5 text-emerald-400" />
                                    <h2 className="text-lg font-extrabold tracking-wide">Intemass Cloud — API-Only Tenant Access Gateway</h2>
                                </div>
                                <p className="text-xs text-indigo-200 mt-1">
                                    All databases, OCR pipelines, and object storage run exclusively in the Cloud. Schools and external customers connect strictly via tenant-isolated <code className="bg-indigo-900/70 px-1.5 py-0.5 rounded">/api/v1</code> keys.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-3">
                                <a
                                    href="/school-portal/"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-4 py-2 bg-indigo-500 hover:bg-indigo-400 text-white font-extrabold text-xs rounded-lg inline-flex items-center gap-1.5 transition shadow"
                                >
                                    <ExternalLink size={14} /> Open School Exam Portal (Option 2)
                                </a>
                                <a
                                    href="/api/docs"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs rounded-lg inline-flex items-center gap-1.5 transition shadow"
                                >
                                    <ExternalLink size={14} /> Open Swagger API Docs
                                </a>
                                <button
                                    onClick={fetchCloudGatewayData}
                                    className="px-3 py-2 bg-indigo-800/70 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg inline-flex items-center gap-1.5 transition"
                                >
                                    <RefreshCw size={14} /> Refresh
                                </button>
                            </div>
                        </div>

                        {/* Cloud Telemetry Cards */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
                                <p className="text-[11px] font-bold uppercase text-gray-500">Cloud Database</p>
                                <p className="text-lg font-extrabold text-gray-900 mt-1 uppercase">
                                    {cloudStatus?.cloud_migration.database_engine || 'Loading...'}
                                </p>
                                <span className={`inline-block mt-2 text-[10px] font-bold px-2 py-0.5 rounded-full ${cloudStatus?.cloud_migration.database_connected ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                                    {cloudStatus?.cloud_migration.database_connected ? 'Connected' : 'Checking'}
                                </span>
                            </div>

                            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
                                <p className="text-[11px] font-bold uppercase text-gray-500">Cloud Object Storage</p>
                                <p className="text-lg font-extrabold text-gray-900 mt-1">
                                    {cloudStatus?.cloud_migration.storage.connected ? 'MinIO S3 Cloud' : 'S3 / Local Fallback'}
                                </p>
                                <p className="text-[11px] text-gray-500 mt-1">
                                    Bucket: <span className="font-mono font-semibold">{cloudStatus?.cloud_migration.storage.bucket || 'intemass-submissions'}</span>
                                </p>
                            </div>

                            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
                                <p className="text-[11px] font-bold uppercase text-gray-500">Active School API Keys</p>
                                <p className="text-2xl font-extrabold text-indigo-700 mt-1">
                                    {cloudStatus?.gateway_metrics.active_api_keys ?? 0}
                                    <span className="text-xs font-semibold text-gray-400 ml-1">/ {cloudStatus?.gateway_metrics.total_api_keys ?? 0} issued</span>
                                </p>
                                <p className="text-[11px] text-emerald-700 font-semibold mt-1">SHA-256 Hashed + Scoped</p>
                            </div>

                            <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
                                <p className="text-[11px] font-bold uppercase text-gray-500">External API Requests</p>
                                <p className="text-2xl font-extrabold text-gray-900 mt-1">
                                    {cloudStatus?.gateway_metrics.total_api_requests ?? 0}
                                </p>
                                <p className="text-[11px] text-indigo-600 font-semibold mt-1">Audited & Rate-Limited</p>
                            </div>
                        </div>

                        {/* Row 2: Issue Key + Live Sandbox Tester */}
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                            {/* Provision School API Key */}
                            <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm space-y-4">
                                <div className="flex items-center gap-2 border-b border-gray-100 pb-3">
                                    <Key className="w-5 h-5 text-indigo-600" />
                                    <h3 className="text-sm font-extrabold uppercase tracking-wider text-gray-900">Issue School Tenant API Key</h3>
                                </div>
                                <form onSubmit={handleGenerateApiKey} className="space-y-4">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Target School Tenant</label>
                                        <select
                                            value={selectedSchoolId}
                                            onChange={(e) => setSelectedSchoolId(e.target.value)}
                                            className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-gray-50"
                                        >
                                            {(cloudStatus?.schools || [
                                                { id: 'sch-mf-001', name: 'MegaForte Academy Singapore', code: 'MF-SG' },
                                                { id: 'sch-stj-002', name: 'St. Jude STEM Institute', code: 'STJ-01' }
                                            ]).map(s => (
                                                <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <div className="sm:col-span-2">
                                            <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Key Label / System Name</label>
                                            <input
                                                type="text"
                                                required
                                                placeholder="e.g. School ERP Production Key"
                                                value={newKeyName}
                                                onChange={(e) => setNewKeyName(e.target.value)}
                                                className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-gray-50"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Rate Limit / Min</label>
                                            <input
                                                type="number"
                                                min="10"
                                                value={newRateLimit}
                                                onChange={(e) => setNewRateLimit(e.target.value)}
                                                className="w-full border border-gray-300 rounded-lg p-2.5 text-sm bg-gray-50"
                                            />
                                        </div>
                                    </div>
                                    <button type="submit" className="w-full bg-indigo-700 hover:bg-indigo-800 text-white py-2.5 rounded-lg font-bold text-xs uppercase tracking-wider transition shadow">
                                        Generate Tenant API Key
                                    </button>
                                </form>

                                {freshRawKey && (
                                    <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-4 space-y-2">
                                        <p className="text-xs font-extrabold text-emerald-900">
                                            API Key Generated (Copy now — shown only once):
                                        </p>
                                        <div className="flex items-center gap-2">
                                            <code className="flex-1 bg-white border border-emerald-200 px-3 py-2 rounded text-xs font-mono text-gray-900 break-all">
                                                {freshRawKey}
                                            </code>
                                            <button
                                                onClick={handleCopyKey}
                                                className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-xs font-bold inline-flex items-center gap-1"
                                            >
                                                {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                                                {copiedKey ? 'Copied' : 'Copy'}
                                            </button>
                                        </div>
                                        <pre className="bg-slate-900 text-emerald-300 p-2.5 rounded text-[11px] overflow-x-auto">
{`curl -H "X-API-Key: ${freshRawKey}" ${window.location.origin}/api/v1/reports/master`}
                                        </pre>
                                    </div>
                                )}
                            </div>

                            {/* Live API Sandbox Tester */}
                            <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm space-y-4">
                                <div className="flex items-center gap-2 border-b border-gray-100 pb-3">
                                    <Play className="w-5 h-5 text-emerald-600" />
                                    <h3 className="text-sm font-extrabold uppercase tracking-wider text-gray-900">Live External API Sandbox</h3>
                                </div>
                                <div className="space-y-3">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 uppercase mb-1">School X-API-Key Header</label>
                                        <input
                                            type="text"
                                            placeholder="Paste intm_live_... key (or leave blank to test 401 block)"
                                            value={testApiKey}
                                            onChange={(e) => setTestApiKey(e.target.value)}
                                            className="w-full border border-gray-300 rounded-lg p-2 text-xs font-mono bg-gray-50"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 uppercase mb-1">Endpoint</label>
                                        <select
                                            value={testEndpoint}
                                            onChange={(e) => setTestEndpoint(e.target.value)}
                                            className="w-full border border-gray-300 rounded-lg p-2 text-xs font-mono bg-gray-50"
                                        >
                                            <option value="GET /api/v1/school">GET /api/v1/school (School Profile & Metrics)</option>
                                            <option value="GET /api/v1/students">GET /api/v1/students (Tenant Student Roster)</option>
                                            <option value="GET /api/v1/reports/master">GET /api/v1/reports/master (Whole-School Master Report)</option>
                                            <option value="POST /api/v1/evaluate">POST /api/v1/evaluate (Cloud AI Grading Engine)</option>
                                        </select>
                                    </div>
                                    {testEndpoint.startsWith('POST') && (
                                        <div>
                                            <label className="block text-xs font-bold text-gray-600 uppercase mb-1">JSON Request Body</label>
                                            <textarea
                                                rows={5}
                                                value={testEvalPayload}
                                                onChange={(e) => setTestEvalPayload(e.target.value)}
                                                className="w-full border border-gray-300 rounded-lg p-2 text-xs font-mono bg-slate-900 text-indigo-200"
                                            />
                                        </div>
                                    )}
                                    <button
                                        onClick={handleRunSandboxTest}
                                        disabled={testingApi}
                                        className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-lg font-bold text-xs uppercase tracking-wider transition shadow disabled:opacity-60"
                                    >
                                        {testingApi ? 'Calling Cloud API...' : 'Send Live API Request'}
                                    </button>
                                    {testResult && (
                                        <div className="space-y-1">
                                            <div className="flex items-center justify-between text-xs font-bold">
                                                <span>Response Output</span>
                                                <span className={`px-2 py-0.5 rounded ${testResult.status >= 200 && testResult.status < 300 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                                                    HTTP {testResult.status}
                                                </span>
                                            </div>
                                            <pre className="bg-slate-950 text-emerald-300 p-3 rounded-lg text-[11px] max-h-56 overflow-auto font-mono">
                                                {testResult.body}
                                            </pre>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Row 3: Provisioned Keys Directory */}
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                                <h3 className="text-sm font-extrabold uppercase tracking-wider text-gray-900">Provisioned School API Keys</h3>
                                <span className="text-xs text-gray-500 font-semibold">{apiKeys.length} keys</span>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="min-w-full divide-y divide-gray-200 text-xs">
                                    <thead className="bg-gray-50 text-gray-500 uppercase font-bold">
                                        <tr>
                                            <th className="px-5 py-3 text-left">School Tenant</th>
                                            <th className="px-5 py-3 text-left">Key Name & Prefix</th>
                                            <th className="px-5 py-3 text-left">Scopes</th>
                                            <th className="px-5 py-3 text-center">Requests</th>
                                            <th className="px-5 py-3 text-center">Status</th>
                                            <th className="px-5 py-3 text-right">Action</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {apiKeys.map((k) => {
                                            const active = k.is_active === 1 || k.is_active === true;
                                            return (
                                                <tr key={k.id} className="hover:bg-gray-50">
                                                    <td className="px-5 py-3 font-bold text-gray-900">
                                                        {k.school_name || k.school_id}
                                                        <span className="ml-1.5 text-[10px] bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded">{k.school_code || 'SCH'}</span>
                                                    </td>
                                                    <td className="px-5 py-3">
                                                        <div className="font-semibold text-gray-900">{k.name}</div>
                                                        <div className="font-mono text-[11px] text-gray-500">{k.key_prefix}</div>
                                                    </td>
                                                    <td className="px-5 py-3 font-mono text-[11px] text-indigo-700">{k.scopes}</td>
                                                    <td className="px-5 py-3 text-center font-bold text-gray-900">{k.request_count || 0}</td>
                                                    <td className="px-5 py-3 text-center">
                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${active ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                                                            {active ? 'ACTIVE' : 'REVOKED'}
                                                        </span>
                                                    </td>
                                                    <td className="px-5 py-3 text-right">
                                                        {active && (
                                                            <button
                                                                onClick={() => handleRevokeKey(k.id)}
                                                                className="px-2.5 py-1 bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 rounded font-bold inline-flex items-center gap-1 transition"
                                                            >
                                                                <Ban size={12} /> Revoke
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                        {apiKeys.length === 0 && (
                                            <tr>
                                                <td colSpan={6} className="px-5 py-8 text-center text-gray-400 font-semibold">
                                                    No school API keys issued yet. Generate one above to test API-only tenant access.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        {/* Row 4: Live API Audit Logs */}
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
                                <Activity className="w-4 h-4 text-indigo-600" />
                                <h3 className="text-sm font-extrabold uppercase tracking-wider text-gray-900">Live API Gateway Audit Log</h3>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="min-w-full divide-y divide-gray-200 text-xs">
                                    <thead className="bg-gray-50 text-gray-500 uppercase font-bold">
                                        <tr>
                                            <th className="px-5 py-2.5 text-left">Time</th>
                                            <th className="px-5 py-2.5 text-left">School Tenant</th>
                                            <th className="px-5 py-2.5 text-left">Endpoint</th>
                                            <th className="px-5 py-2.5 text-center">HTTP Status</th>
                                            <th className="px-5 py-2.5 text-right">Latency</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100 font-mono">
                                        {auditLogs.map((log) => (
                                            <tr key={log.id} className="hover:bg-gray-50">
                                                <td className="px-5 py-2.5 text-gray-500">{new Date(log.created_at).toLocaleTimeString()}</td>
                                                <td className="px-5 py-2.5 font-sans font-semibold text-gray-800">{log.school_name || 'Unauthenticated'}</td>
                                                <td className="px-5 py-2.5 text-indigo-800">{log.method} {log.endpoint}</td>
                                                <td className="px-5 py-2.5 text-center">
                                                    <span className={`px-2 py-0.5 rounded font-bold ${log.status_code < 300 ? 'bg-emerald-100 text-emerald-800' : log.status_code < 500 ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'}`}>
                                                        {log.status_code}
                                                    </span>
                                                </td>
                                                <td className="px-5 py-2.5 text-right text-gray-600">{log.response_time_ms} ms</td>
                                            </tr>
                                        ))}
                                        {auditLogs.length === 0 && (
                                            <tr>
                                                <td colSpan={5} className="px-5 py-6 text-center font-sans text-gray-400">
                                                    No API traffic logged yet. Run a request in the Live External API Sandbox above.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'questions' && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                        <div className="lg:col-span-1 bg-white p-6 rounded-sm shadow-sm border border-gray-100 h-fit">
                            <h2 className="text-sm font-extrabold mb-4 uppercase tracking-widest text-primary-900 border-b-2 border-primary-100 pb-2">Create New Question</h2>
                            <form onSubmit={handleCreateQuestion} className="space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Question Type</label>
                                    <select className="w-full border border-gray-300 p-2 focus:border-primary-500 text-sm outline-none bg-gray-50" value={newType} onChange={(e) => setNewType(e.target.value)}>
                                        <option value="essay">Essay</option>
                                        <option value="short_answer">Short Answer</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Question Text</label>
                                    <textarea required className="w-full border border-gray-300 p-2 focus:border-primary-500 text-sm outline-none bg-gray-50" rows={4} value={newQuestionText} onChange={(e) => setNewQuestionText(e.target.value)} />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Standard/Model Answer</label>
                                    <textarea className="w-full border border-gray-300 p-2 focus:border-primary-500 text-sm outline-none bg-gray-50" rows={4} value={newStandardAnswer} onChange={(e) => setNewStandardAnswer(e.target.value)} />
                                </div>
                                <button type="submit" className="w-full bg-primary-800 text-white py-2 mt-2 hover:bg-primary-900 font-bold uppercase tracking-wider text-sm transition shadow-md">
                                    Create Question
                                </button>
                            </form>
                        </div>

                        <div className="lg:col-span-2 bg-white p-6 rounded-sm shadow-sm border border-gray-100">
                            <h2 className="text-sm font-extrabold mb-4 uppercase tracking-widest text-primary-900 border-b-2 border-primary-100 pb-2">Question Bank Data</h2>
                            <div className="space-y-4">
                                {questions.map((q) => (
                                    <div key={q.id} className="border border-gray-200 p-4 hover:border-primary-300 transition-colors bg-gray-50">
                                        <div className="flex justify-between items-start mb-2">
                                            <span className="inline-flex items-center px-2 py-0.5 text-[10px] font-bold bg-primary-100 text-primary-800 uppercase tracking-widest">
                                                {q.type.replace('_', ' ')}
                                            </span>
                                            <span className="text-xs text-gray-400 font-bold">{new Date(q.created_at).toLocaleDateString()}</span>
                                        </div>
                                        <p className="text-gray-900 whitespace-pre-wrap text-sm font-medium">{q.question_text}</p>
                                    </div>
                                ))}
                                {questions.length === 0 && <p className="text-gray-400 text-center py-8 text-sm font-bold uppercase tracking-widest">No questions created yet.</p>}
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'users' && (
                    <div className="bg-white rounded-sm shadow-sm border border-gray-100 overflow-hidden">
                        <div className="px-6 py-5 border-b-2 border-primary-100">
                            <h3 className="text-sm font-extrabold uppercase tracking-widest text-primary-900">User Directory</h3>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="min-w-full divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="px-6 py-3 text-left text-[10px] font-black tracking-widest text-gray-500 uppercase">User</th>
                                        <th className="px-6 py-3 text-left text-[10px] font-black tracking-widest text-gray-500 uppercase">Role</th>
                                        <th className="px-6 py-3 text-left text-[10px] font-black tracking-widest text-gray-500 uppercase">Institution</th>
                                        <th className="px-6 py-3 text-left text-[10px] font-black tracking-widest text-gray-500 uppercase">Join Date</th>
                                    </tr>
                                </thead>
                                <tbody className="bg-white divide-y divide-gray-200">
                                    {usersList.map((u) => (
                                        <tr key={u.id} className="hover:bg-gray-50">
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <div className="text-sm font-bold text-gray-900">{u.full_name || 'N/A'}</div>
                                                <div className="text-xs text-gray-500">{u.email}</div>
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <span className={`inline-flex items-center px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ${u.role === 'master' ? 'bg-purple-100 text-purple-800' : u.role === 'teacher' ? 'bg-blue-100 text-blue-800' : 'bg-green-100 text-green-800'}`}>
                                                    {u.role}
                                                </span>
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-600">{u.institution || 'N/A'}</td>
                                            <td className="px-6 py-4 whitespace-nowrap text-xs font-bold text-gray-400">{new Date(u.created_at).toLocaleDateString()}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {activeTab === 'assignments' && (
                    <div className="bg-white rounded-sm shadow-sm border border-gray-100 overflow-hidden">
                        <div className="px-6 py-5 border-b-2 border-primary-100">
                            <h3 className="text-sm font-extrabold uppercase tracking-widest text-primary-900">Global Assignments</h3>
                        </div>
                        <ul className="divide-y divide-gray-200">
                            {assignments.map((assignment) => (
                                <li key={assignment.id} className="p-6 hover:bg-gray-50 transition border-l-4 border-transparent hover:border-primary-500">
                                    <div className="flex justify-between items-start">
                                        <div>
                                            <h4 className="text-sm font-extrabold tracking-wider uppercase text-gray-900">{assignment.title}</h4>
                                            <p className="text-sm text-gray-600 mt-2 font-medium">{assignment.instructions}</p>
                                        </div>
                                        <div className="text-right">
                                            <div className="text-xs font-bold uppercase tracking-widest text-primary-700 bg-primary-50 px-3 py-1">Due: {new Date(assignment.due_date).toLocaleDateString()}</div>
                                        </div>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </main>
        </div>
    );
}
