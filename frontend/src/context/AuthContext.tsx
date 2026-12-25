import React, { createContext, useContext, useState, useEffect } from 'react';

type UserRole = 'student' | 'teacher' | 'master';

interface User {
    id: string;
    email: string;
    role: UserRole;
    fullName?: string;
    institution?: string;
    school_id?: string;
    school_name?: string;
    school_code?: string;
    roll_number?: string;
    class_name?: string;
}

interface AuthContextType {
    user: User | null;
    token: string | null;
    login: (token: string, user: User) => void;
    logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    const [token, setToken] = useState<string | null>(null);

    useEffect(() => {
        // Prefer per-tab sessionStorage so Student and Teacher tabs in the same browser do not overwrite each other
        let storedToken = sessionStorage.getItem('token');
        let storedUser = sessionStorage.getItem('user');
        if (!storedToken || !storedUser) {
            storedToken = localStorage.getItem('token');
            storedUser = localStorage.getItem('user');
            if (storedToken && storedUser) {
                sessionStorage.setItem('token', storedToken);
                sessionStorage.setItem('user', storedUser);
            }
        }
        if (storedToken && storedUser) {
            setToken(storedToken);
            setUser(JSON.parse(storedUser));
        }
    }, []);

    const login = (newToken: string, newUser: User) => {
        setToken(newToken);
        setUser(newUser);
        sessionStorage.setItem('token', newToken);
        sessionStorage.setItem('user', JSON.stringify(newUser));
        localStorage.setItem('token', newToken);
        localStorage.setItem('user', JSON.stringify(newUser));
    };

    const logout = () => {
        setToken(null);
        setUser(null);
        sessionStorage.removeItem('token');
        sessionStorage.removeItem('user');
        localStorage.removeItem('token');
        localStorage.removeItem('user');
    };

    return (
        <AuthContext.Provider value={{ user, token, login, logout }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
